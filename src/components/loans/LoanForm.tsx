import { useEffect, useMemo, useRef, useState } from 'react';
import type { Device } from '../../types';
import { parseScannedCode, resolveDeviceMatches } from '../../utils/normalizeSearch';
import { getOperationalAlias, operationalTypeLabel } from '../../utils/classifyDevice';
import { Button } from '../layout/Button';
import { SelectField } from '../layout/SelectField';
import { ScannerPanel } from './ScannerPanel';
import { ScanMessage } from './ScanMessage';
import { getSiteSettings } from '../../services/authApi';
import { getActiveLoanAccessories, getLoanSuggestions, type LoanBatchResponse, type LoanSuggestion } from '../../services/loansApi';
import { confirmDialog } from '../layout/Feedback';
import { getLoanState } from '../../utils/deviceState';
import { SuggestField } from './SuggestField';

type ScanItem = {
  id: string;
  etiqueta: string;
  alias: string;
  tipo: string;
  estado: string;
  disponible: boolean;
  motivo?: string;
};

type LoanActionResult = { synced?: boolean; message?: string } | void;
type LoanUiState = 'available' | 'loaned' | 'blocked' | 'unknown';
type BarcodeDetectorInstance = {
  detect: (source: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
};
type BarcodeDetectorConstructor = new (options?: { formats?: string[] }) => BarcodeDetectorInstance;

const DEFAULT_GRADE_OPTIONS = [
  '1N', '1F', '1S',
  '2N', '2F', '2S',
  '3N', '3F', '3S',
  '4N', '4F', '4S',
  '5N', '5F', '5S',
  '6N', '6F', '6S'
];
const SCHOOL_LEVEL_OPTIONS = ['EP', 'ES'];
const DEFAULT_ACCESSORIES = ['Cargador', 'Mouse', 'Bolso', 'Cable HDMI', 'Adaptador', 'Lápiz óptico', 'Auriculares'];

export function LoanForm({ devices, onLend, onReturn, onRelend, onLendBatch, consultationMode, initialCode = '', batchSeed }: { devices: Device[]; onLend: (payload: Record<string, unknown>) => Promise<LoanActionResult>; onReturn: (payload: Record<string, unknown>) => Promise<LoanActionResult>; onRelend?: (payload: Record<string, unknown>) => Promise<LoanActionResult>; onLendBatch: (payload: Record<string, unknown> & { etiquetas: string[] }) => Promise<LoanBatchResponse>; consultationMode: boolean; initialCode?: string; batchSeed?: { etiquetas: string[]; nonce: number } }) {
  const [code, setCode] = useState('');
  const [person, setPerson] = useState('');
  const [role, setRole] = useState('');
  const [location, setLocation] = useState('');
  const [reason, setReason] = useState('');
  const [locationDetail, setLocationDetail] = useState('');
  const [reasonDetail, setReasonDetail] = useState('');
  const [course, setCourse] = useState('');
  const [schoolLevel, setSchoolLevel] = useState('');
  const [comment, setComment] = useState('');
  const [loanAccessories, setLoanAccessories] = useState<string[]>([]);
  const [returnedAccessories, setReturnedAccessories] = useState<string[]>([]);
  const [expectedAccessories, setExpectedAccessories] = useState<string[]>([]);
  const [customAccessory, setCustomAccessory] = useState('');
  const [accessoriesOpen, setAccessoriesOpen] = useState(false);
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [suggestions, setSuggestions] = useState<LoanSuggestion[]>([]);
  const [continuousScan, setContinuousScan] = useState(false);
  const [scanItems, setScanItems] = useState<ScanItem[]>([]);
  const [scanMessage, setScanMessage] = useState<{ tone: 'info' | 'warn' | 'error'; text: string; success?: boolean } | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const codeInputRef = useRef<HTMLInputElement | null>(null);
  const personInputRef = useRef<HTMLInputElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanFrameRef = useRef<number | null>(null);
  const lastQrRef = useRef('');
  const matches = useMemo(() => code ? resolveDeviceMatches(devices, code) : [], [devices, code]);
  const selected = matches.length === 1 ? matches[0] : undefined;
  const selectedLoanState = getLoanUiState(selected);
  const unavailableMessage = selected && selectedLoanState === 'blocked'
    ? `${selected.etiqueta} está ${selected.estado || 'no disponible'}. No se puede prestar ni devolver desde esta pantalla.`
    : '';
  const roleOptions = normalizeStringOptions(settings['loan.roles'], ['DOE', 'Alumno', 'Maestra', 'Profesor', 'Directivo', 'Preceptor', 'Otro']);
  const locationOptions = (settings['loan.locations'] as Array<{ label: string; requiresDetail?: boolean; requiresCourse?: boolean }>) || [{ label: 'Aula', requiresCourse: true }, { label: 'DOE' }, { label: 'Planificación móvil' }, { label: 'Otro', requiresDetail: true }];
  const motiveOptions = (settings['loan.motives'] as Array<{ label: string; requiresDetail?: boolean }>) || [{ label: 'Planificación' }, { label: 'Préstamo autorizado' }, { label: 'Otro', requiresDetail: true }];
  const gradeOptions = mergeStringOptions(settings['loan.gradeOptions'], DEFAULT_GRADE_OPTIONS);
  const selectedLocation = locationOptions.find(item => item.label === location);
  const selectedReason = motiveOptions.find(item => item.label === reason);
  const requiresSchoolCourse = Boolean(selectedLocation?.requiresCourse);

  // Prestar sin mouse: después de la persona, el primer dato que falta (Rol,
  // Ubicación, curso o detalles que la opción pide; Motivo, comentario y
  // accesorios son opcionales y se saltean). Si no falta nada, el botón principal.
  const firstMissingField = () => {
    const form = formRef.current;
    if (!form) return null;
    const byLabel = (label: string) => form.querySelector<HTMLElement>(`[aria-label="${label}"]`);
    if (!role) return byLabel('Rol');
    if (!location) return byLabel('Ubicación');
    if (requiresSchoolCourse && !schoolLevel) return byLabel('Nivel');
    if (requiresSchoolCourse && !course) return byLabel('Grado, año o curso');
    if (selectedLocation?.requiresDetail && !locationDetail.trim()) return byLabel('Especificar ubicación');
    if (selectedReason?.requiresDetail && !reasonDetail.trim()) return byLabel('Especificar motivo');
    return null;
  };
  const primaryAction = () => formRef.current?.querySelector<HTMLButtonElement>('[data-loan-primary]:not(:disabled)') || null;
  // Al elegir una sugerencia los datos llegan en el próximo render: el salto se
  // hace en un efecto, con los valores ya puestos.
  const [afterPick, setAfterPick] = useState(0);
  useEffect(() => {
    if (!afterPick) return;
    (firstMissingField() || primaryAction())?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [afterPick]);
  // Enter en Persona con la lista cerrada: si está todo, presta (o lo que diga el
  // botón principal); si falta algo, lleva ahí.
  const onPersonEnter = () => {
    if (!person.trim()) return;
    const missing = firstMissingField();
    if (missing) { missing.focus(); return; }
    primaryAction()?.click();
  };

  useEffect(() => {
    if (!initialCode) return;
    setCode(initialCode);
    window.setTimeout(() => codeInputRef.current?.focus(), 0);
  }, [initialCode]);

  // Lote elegido en la grilla de equipos: entra a la lista del escaneo continuo,
  // así persona/rol/ubicación se cargan una sola vez para todos.
  useEffect(() => {
    if (!batchSeed?.etiquetas.length) return;
    const found = batchSeed.etiquetas
      .map(etiqueta => devices.find(device => device.etiqueta === etiqueta))
      .filter((device): device is Device => Boolean(device));
    setContinuousScan(true);
    setScanItems(items => {
      const known = new Set(items.map(item => item.id));
      const nuevos = found.filter(device => !known.has(device.id)).map(device => {
        const disponible = getLoanUiState(device) === 'available';
        return {
          id: device.id,
          etiqueta: device.etiqueta,
          alias: getOperationalAlias(device),
          tipo: operationalTypeLabel(device),
          estado: String(device.estado || ''),
          disponible,
          motivo: disponible ? '' : `No disponible (${device.estado || 'sin estado'})`
        };
      });
      return [...items, ...nuevos];
    });
    setScanMessage({ tone: 'info', text: `${found.length} ${found.length === 1 ? 'equipo agregado' : 'equipos agregados'} desde la grilla. Completá persona y confirmá.` });
    window.setTimeout(() => personInputRef.current?.focus(), 0);
    // Solo reacciona a un lote nuevo; `devices` se lee en el momento.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchSeed?.nonce]);

  useEffect(() => {
    getSiteSettings().then(r => setSettings(r.settings || {})).catch(() => {});
  }, []);

  useEffect(() => () => stopCamera(), []);

  useEffect(() => {
    if (!cameraOpen || !videoRef.current || !streamRef.current) return;
    const video = videoRef.current;
    video.srcObject = streamRef.current;
    void video.play().then(() => startQrScan()).catch(() => undefined);
  }, [cameraOpen]);

  useEffect(() => {
    let cancelled = false;
    setExpectedAccessories([]);
    setReturnedAccessories([]);
    if (!selected?.etiqueta || selectedLoanState !== 'loaned') return () => { cancelled = true; };
    getActiveLoanAccessories(selected.etiqueta)
      .then(response => { if (!cancelled) setExpectedAccessories(response.accessories || []); })
      .catch(() => { if (!cancelled) setExpectedAccessories([]); });
    return () => { cancelled = true; };
  }, [selected?.etiqueta, selectedLoanState]);

  const payload = () => ({
    etiqueta: selected?.etiqueta, person, role, location, locationDetail, course, schoolLevel, reason, reasonDetail, comment,
    accessories: selectedLoanState === 'available' ? loanAccessories : undefined,
    returnedAccessories: selectedLoanState === 'loaned' ? returnedAccessories : undefined
  });

  const reset = () => {
    setCode(''); setPerson(''); setRole(''); setLocation(''); setLocationDetail(''); setCourse(''); setSchoolLevel(''); setReason(''); setReasonDetail(''); setComment('');
    setSuggestions([]);
    setLoanAccessories([]); setReturnedAccessories([]); setExpectedAccessories([]); setCustomAccessory(''); setAccessoriesOpen(false);
    codeInputRef.current?.focus();
  };

  // Recomendador: al tipear la persona, sugerir personas conocidas del historial.
  useEffect(() => {
    const q = person.trim();
    if (q.length < 2) { setSuggestions([]); return; }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      getLoanSuggestions(q)
        .then(response => { if (!cancelled) setSuggestions(response.suggestions || []); })
        .catch(() => { if (!cancelled) setSuggestions([]); });
    }, 180);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [person]);

  const suggestionOptions = useMemo(() => suggestions.map(suggestion => ({
    key: suggestion.persona,
    title: suggestion.persona,
    tag: suggestion.source === 'lista' ? 'Lista' : undefined,
    detail: [
      [suggestion.rol, suggestion.curso || suggestion.ubicacion].filter(Boolean).join(' · ') || (suggestion.count ? 'sin datos previos' : ''),
      suggestion.count ? `${suggestion.count}×` : ''
    ].filter(Boolean).join(' · ')
  })), [suggestions]);

  // Al elegir una persona conocida, pre-rellenar rol/ubicación/motivo/curso más usados.
  const applySuggestion = (suggestion: LoanSuggestion) => {
    setPerson(suggestion.persona);
    if (suggestion.rol && roleOptions.includes(suggestion.rol)) setRole(suggestion.rol);
    if (suggestion.ubicacion && locationOptions.some(item => item.label === suggestion.ubicacion)) setLocation(suggestion.ubicacion);
    if (suggestion.motivo && motiveOptions.some(item => item.label === suggestion.motivo)) setReason(suggestion.motivo);
    if (suggestion.curso) {
      const parts = suggestion.curso.split('·').map(part => part.trim()).filter(Boolean);
      const level = parts.find(part => SCHOOL_LEVEL_OPTIONS.includes(part));
      const grade = parts.find(part => gradeOptions.includes(part));
      if (level) setSchoolLevel(level);
      if (grade) setCourse(grade);
    }
  };

  const handleLend = async () => {
    if (busyRef.current || consultationMode || selectedLoanState !== 'available') return;
    const validation = validateLoanFields();
    if (validation) {
      setScanMessage({ tone: 'error', text: validation });
      return;
    }
    const data = payload();
    busyRef.current = true;
    setBusy(true);
    try {
      const result = await onLend(data);
      const synced = !(result && result.synced === false);
      setScanMessage({ tone: synced ? 'info' : 'warn', text: result?.message || 'Préstamo registrado.', success: synced });
      reset();
    } catch (error) {
      setScanMessage({ tone: 'error', text: error instanceof Error ? error.message : 'No se pudo registrar el préstamo.' });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleReturn = async () => {
    if (busyRef.current || consultationMode || selectedLoanState !== 'loaned') return;
    const data = payload();
    busyRef.current = true;
    setBusy(true);
    try {
      const result = await onReturn(data);
      const synced = !(result && result.synced === false);
      setScanMessage({ tone: synced ? 'info' : 'warn', text: result?.message || 'Devolución registrada.', success: synced });
      reset();
    } catch (error) {
      setScanMessage({ tone: 'error', text: error instanceof Error ? error.message : 'No se pudo registrar la devolución.' });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  // Ningún dato es obligatorio: a veces se presta sin saber el nombre (ej. "una
  // profe de 3.º, notebook azul"). Solo hace falta algo que identifique a quién:
  // la persona o un comentario. El server aplica la misma regla.
  const validateLoanFields = () => {
    if (!person.trim() && !comment.trim()) return 'Anotá la persona o, si no la sabés, un comentario con lo que sepas (curso, cómo es, etc.).';
    return '';
  };

  // El equipo figura prestado a otra persona (ej. el turno anterior no lo
  // devolvió): se registra la devolución y el préstamo nuevo de una.
  const handleRelend = async () => {
    if (busyRef.current || consultationMode || selectedLoanState !== 'loaned' || !onRelend) return;
    const validation = validateLoanFields();
    if (validation) {
      setScanMessage({ tone: 'error', text: validation });
      return;
    }
    const data = { ...payload(), accessories: returnedAccessories };
    busyRef.current = true;
    setBusy(true);
    try {
      const result = await onRelend(data);
      const synced = !(result && result.synced === false);
      setScanMessage({ tone: synced ? 'info' : 'warn', text: result?.message || 'Devolución y préstamo registrados.', success: synced });
      reset();
    } catch (error) {
      setScanMessage({ tone: 'error', text: error instanceof Error ? error.message : 'No se pudo registrar la devolución y el préstamo.' });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const addToContinuousScan = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const found = resolveDeviceMatches(devices, trimmed);
    if (found.length === 0) {
      setScanMessage({ tone: 'error', text: `No se encontró ningún equipo para "${trimmed}".` });
      return;
    }
    if (found.length > 1) {
      setScanMessage({ tone: 'warn', text: `Hay más de un equipo posible para "${trimmed}". Especificá mejor.` });
      return;
    }
    const device = found[0];
    if (scanItems.some(item => item.id === device.id)) {
      setScanMessage({ tone: 'warn', text: `${device.etiqueta} ya estaba en la lista.` });
      return;
    }
    const disponible = getLoanUiState(device) === 'available';
    const motivo = disponible ? '' : `No disponible (${device.estado || 'sin estado'})`;
    setScanItems(items => [...items, {
      id: device.id,
      etiqueta: device.etiqueta,
      alias: getOperationalAlias(device),
      tipo: operationalTypeLabel(device),
      estado: String(device.estado || ''),
      disponible,
      motivo
    }]);
    setScanMessage({ tone: disponible ? 'info' : 'warn', text: disponible ? `Agregado: ${device.etiqueta}` : `Agregado con error: ${device.etiqueta} (${device.estado})` });
    setCode('');
    codeInputRef.current?.focus();
  };

  const onCodeKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!continuousScan || event.key !== 'Enter') return;
    event.preventDefault();
    addToContinuousScan(code);
  };

  const handleAddCurrent = () => {
    if (!code.trim()) return;
    addToContinuousScan(code);
  };

  const removeScanItem = (id: string) => {
    setScanItems(items => items.filter(item => item.id !== id));
  };

  const clearScanList = () => {
    setScanItems([]);
    setScanMessage(null);
  };

  const cancelContinuousScan = async () => {
    if (scanItems.length && !(await confirmDialog({ title: 'Salir del escaneo continuo', message: `Hay ${scanItems.length} equipos en la lista. ¿Los conservás para la próxima vez?`, confirmLabel: 'Conservar lista', cancelLabel: 'Vaciar lista' }))) {
      setScanItems([]);
    }
    setContinuousScan(false);
    setScanMessage(null);
  };

  const toggleContinuous = () => {
    if (continuousScan) {
      cancelContinuousScan();
    } else {
      setContinuousScan(true);
      setScanMessage({ tone: 'info', text: 'Escaneo continuo activado. Escaneá los equipos uno detrás del otro.' });
      codeInputRef.current?.focus();
    }
  };

  const validScanItems = scanItems.filter(item => item.disponible);
  const invalidScanItems = scanItems.filter(item => !item.disponible);

  const openCamera = async () => {
    setCameraError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('No se pudo abrir la cámara. Este navegador no permite acceso a cámara.');
      return;
    }
    if (!window.isSecureContext) {
      const host = window.location.hostname;
      const local = host === 'localhost' || host === '127.0.0.1' || host === '::1';
      if (!local) {
        setCameraError('No se pudo abrir la cámara. Verificá permisos del navegador o usá HTTPS/localhost.');
        return;
      }
    }
    try {
      stopCamera();
      lastQrRef.current = '';
      const stream = await openPreferredCamera();
      streamRef.current = stream;
      setCameraOpen(true);
      if (!barcodeDetectorClass()) setCameraError('El escaneo QR no está disponible en este navegador. Podés ingresar el código manualmente.');
    } catch {
      setCameraError('No se pudo abrir la cámara. Verificá permisos del navegador o usá HTTPS/localhost.');
      setCameraOpen(false);
    }
  };

  const stopCamera = () => {
    if (scanFrameRef.current !== null) window.cancelAnimationFrame(scanFrameRef.current);
    scanFrameRef.current = null;
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOpen(false);
  };

  const startQrScan = () => {
    const Detector = barcodeDetectorClass();
    const video = videoRef.current;
    if (!Detector || !video) return;
    const detector = new Detector({ formats: ['qr_code'] });
    const scan = async () => {
      if (!streamRef.current || !videoRef.current) return;
      try {
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          const codes = await detector.detect(video);
          const raw = codes.find(item => item.rawValue)?.rawValue || '';
          const parsed = parseScannedCode(raw);
          if (parsed && parsed !== lastQrRef.current) {
            lastQrRef.current = parsed;
            setCode(parsed);
            setScanMessage({ tone: 'info', text: `QR detectado: ${parsed}` });
            stopCamera();
            codeInputRef.current?.focus();
            return;
          }
        }
      } catch {
        setCameraError('No se pudo leer el QR. Podés ingresar el código manualmente.');
      }
      scanFrameRef.current = window.requestAnimationFrame(scan);
    };
    scanFrameRef.current = window.requestAnimationFrame(scan);
  };

  const handleConfirmMultipleLoan = async () => {
    if (consultationMode || !validScanItems.length) return;
    // Mismas validaciones que el préstamo suelto (antes el lote no pedía rol y el
    // server lo rechazaba entero).
    const validation = validateLoanFields();
    if (validation) {
      setScanMessage({ tone: 'error', text: validation });
      return;
    }
    setBusy(true);
    try {
      // Un solo request para todo el lote.
      let errors: string[] = [];
      try {
        const response = await onLendBatch({ etiquetas: validScanItems.map(item => item.etiqueta), person, role, location, locationDetail, course, schoolLevel, reason, reasonDetail, comment, accessories: loanAccessories });
        errors = response.results.filter(item => !item.ok).map(item => `${item.etiqueta}: ${item.error || 'no se pudo registrar'}`);
      } catch (error) {
        errors = validScanItems.map(item => `${item.etiqueta}: ${error instanceof Error ? error.message : 'error'}`);
      }
      const okCount = validScanItems.length - errors.length;
      setScanMessage({
        tone: errors.length ? 'warn' : 'info',
        text: errors.length
          ? `Se prestaron ${okCount} de ${validScanItems.length}. Errores: ${errors.join('; ')}`
          : `Se prestaron ${okCount} equipos correctamente.`
      });
      setScanItems(items => items.filter(item => !item.disponible));
      setPerson(''); setRole(''); setLocation(''); setLocationDetail(''); setCourse(''); setSchoolLevel(''); setReason(''); setReasonDetail(''); setComment('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form ref={formRef} className="stack" onSubmit={event => event.preventDefault()}>
      <label>Etiqueta 2023 o código</label>
      <div className="scan-input-row">
        <input ref={codeInputRef} className="input" value={code} onChange={event => setCode(event.target.value)} onKeyDown={onCodeKeyDown} placeholder={continuousScan ? 'Escanear y Enter (o agregar a lista)' : 'Ej. D1436 o QR'} autoComplete="off" />
        {continuousScan
          ? <Button type="button" variant="primary" onClick={handleAddCurrent} disabled={!code.trim()}>Agregar a lista</Button>
          : <Button type="button" onClick={() => codeInputRef.current?.focus()}>Foco scanner</Button>}
      </div>
      {!continuousScan && <ScannerPanel device={selected} message={matches.length > 1 ? 'Hay más de un equipo posible. Especificá mejor.' : undefined} />}
      {!continuousScan && (cameraOpen || cameraError) && (
        <div className="camera-panel">
          {cameraOpen && <video ref={videoRef} className="camera-preview" playsInline muted autoPlay />}
          {cameraError && <div className="tool-error">{cameraError}</div>}
          {cameraOpen && <p className="muted">Cámara activa. Escaneá el QR con tu lector habitual o usala como apoyo visual.</p>}
        </div>
      )}
      {!continuousScan && scanMessage && <ScanMessage tone={scanMessage.tone} text={scanMessage.text} success={scanMessage.success} />}
      {!continuousScan && unavailableMessage && <div className="tool-warning">{unavailableMessage}</div>}
      <button className={`toggle-row toggle-row-button ${continuousScan ? 'active' : ''}`} type="button" role="switch" aria-checked={continuousScan} onClick={toggleContinuous}>
        <span className="toggle-pill"><span /></span>
        <strong>Escaneo continuo</strong>
        <span className="muted">{continuousScan ? 'Activado' : 'Desactivado'}</span>
      </button>

      {continuousScan && (
        <div className="continuous-scan-panel">
          {scanMessage && <ScanMessage tone={scanMessage.tone} text={scanMessage.text} success={scanMessage.success} />}
          <div className="continuous-scan-summary">
            <span>Total: <strong>{scanItems.length}</strong></span>
            <span>Disponibles: <strong>{validScanItems.length}</strong></span>
            <span>Con error: <strong>{invalidScanItems.length}</strong></span>
          </div>
          <div className="table-wrap continuous-scan-table">
            <table className="compact-table">
              <thead><tr><th>Etiqueta</th><th>Alias</th><th>Tipo</th><th>Estado</th><th>Disponible</th><th></th></tr></thead>
              <tbody>
                {scanItems.map(item => (
                  <tr key={item.id} className={item.disponible ? '' : 'row-error'}>
                    <td>{item.etiqueta}</td>
                    <td>{item.alias}</td>
                    <td>{item.tipo}</td>
                    <td>{item.estado || '-'}</td>
                    <td>{item.disponible ? 'Sí' : (item.motivo || 'No')}</td>
                    <td><Button className="mini-action-btn" type="button" onClick={() => removeScanItem(item.id)}>Quitar</Button></td>
                  </tr>
                ))}
                {!scanItems.length && <tr><td colSpan={6} className="empty-state">Aún no escaneaste ningún equipo.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="grid-2">
        <label>Persona
          <SuggestField
            ref={personInputRef}
            value={person}
            onChange={setPerson}
            options={suggestionOptions}
            onPick={index => { const suggestion = suggestions[index]; if (suggestion) { applySuggestion(suggestion); setAfterPick(value => value + 1); } }}
            onEnter={onPersonEnter}
            placeholder={selectedLoanState === 'loaned' ? 'A quién se lo pasás (opcional)' : 'Nombre de quien recibe (opcional)'}
          />
        </label>
        <label>Rol<SelectField ariaLabel="Rol" value={role} placeholder="Seleccionar rol" onChange={setRole} options={roleOptions.map(value => ({ value, label: value }))} /></label>
      </div>
      <div className="grid-2">
        <label>Ubicación<SelectField ariaLabel="Ubicación" value={location} placeholder="Seleccionar ubicación" onChange={setLocation} options={locationOptions.map(item => ({ value: item.label, label: item.label }))} /></label>
        <label>Motivo<SelectField ariaLabel="Motivo" value={reason} onChange={setReason} options={[{ value: '', label: 'Sin motivo' }, ...motiveOptions.map(item => ({ value: item.label, label: item.label }))]} /></label>
      </div>
      {(requiresSchoolCourse || selectedLocation?.requiresDetail || selectedReason?.requiresDetail) && (
        <div className="grid-2">
          {requiresSchoolCourse && <label>Nivel<SelectField ariaLabel="Nivel" value={schoolLevel} placeholder="Seleccionar nivel" onChange={setSchoolLevel} options={SCHOOL_LEVEL_OPTIONS.map(value => ({ value, label: value }))} /></label>}
          {requiresSchoolCourse && <label>Grado / Año / Curso<SelectField ariaLabel="Grado, año o curso" value={course} placeholder="Seleccionar curso" onChange={setCourse} options={gradeOptions.map(value => ({ value, label: value }))} /></label>}
          {selectedLocation?.requiresDetail && <label>Especificar ubicación<input className="input" aria-label="Especificar ubicación" value={locationDetail} onChange={event => setLocationDetail(event.target.value)} /></label>}
          {selectedReason?.requiresDetail && <label>Especificar motivo<input className="input" aria-label="Especificar motivo" value={reasonDetail} onChange={event => setReasonDetail(event.target.value)} /></label>}
        </div>
      )}
      <label>Comentario
        <textarea
          className="input loan-comment"
          rows={2}
          value={comment}
          onChange={event => { setComment(event.target.value); autoGrow(event.currentTarget); }}
          ref={element => { if (element) autoGrow(element); }}
          placeholder="Lo que sepas aunque falten datos: color o marca del equipo, curso, cómo es la persona…"
        />
      </label>
        {!continuousScan && selectedLoanState === 'loaned' && (
          <section className="loan-accessories-card">
            <div className="loan-accessories-head">
              <div><strong>Accesorios entregados originalmente</strong><span>Marcá solamente lo que vuelve. No es obligatorio.</span></div>
            </div>
            {expectedAccessories.length ? (
              <div className="loan-accessory-grid">
                {expectedAccessories.map(item => <AccessoryToggle key={item} label={item} checked={returnedAccessories.includes(item)} onChange={() => setReturnedAccessories(toggleList(returnedAccessories, item))} />)}
              </div>
            ) : <p className="muted loan-accessories-empty">No se registraron accesorios para este préstamo.</p>}
          </section>
        )}
        {(selectedLoanState === 'available' || continuousScan) && (
          <section className={`loan-accessories-card ${accessoriesOpen ? 'is-open' : ''}`}>
            <button
              className="loan-accessories-trigger"
              type="button"
              aria-expanded={accessoriesOpen}
              onClick={() => setAccessoriesOpen(value => !value)}
            >
              <span>
                <strong>Accesorios de entrega</strong>
                <small>Opcional</small>
              </span>
              <span className="loan-accessories-chevron" aria-hidden="true">⌄</span>
            </button>
            {accessoriesOpen && (
              <div className="loan-accessories-body">
                <p className="muted">Activá únicamente lo que entregás con el equipo.</p>
                <div className="loan-accessory-grid">
                  {[...new Set([...DEFAULT_ACCESSORIES, ...loanAccessories])].map(item => <AccessoryToggle key={item} label={item} checked={loanAccessories.includes(item)} onChange={() => setLoanAccessories(toggleList(loanAccessories, item))} />)}
                </div>
                <div className="loan-custom-accessory">
                  <input className="input" value={customAccessory} onChange={event => setCustomAccessory(event.target.value)} placeholder="Agregar otro accesorio" />
                  <Button type="button" onClick={() => { const item = customAccessory.trim(); if (!item) return; setLoanAccessories(list => [...new Set([...list, item])]); setCustomAccessory(''); }}>Agregar</Button>
                </div>
              </div>
            )}
          </section>
        )}
      <div className="actions">
        {continuousScan ? (
          <>
            <Button type="button" variant="primary" data-loan-primary="" onClick={handleConfirmMultipleLoan} disabled={consultationMode || busy || !validScanItems.length}>Confirmar préstamo múltiple ({validScanItems.length})</Button>
            <Button type="button" onClick={clearScanList} disabled={busy || !scanItems.length}>Limpiar lista</Button>
            <Button type="button" onClick={cancelContinuousScan} disabled={busy}>Cancelar escaneo continuo</Button>
          </>
        ) : (
          <>
            {selectedLoanState === 'available' && <Button type="button" variant="primary" data-loan-primary="" disabled={consultationMode || busy} onClick={handleLend}>{busy ? 'Prestando...' : 'Prestar'}</Button>}
            {selectedLoanState === 'loaned' && <Button type="button" variant="success" disabled={consultationMode || busy} onClick={handleReturn}>{busy ? 'Devolviendo...' : 'Devolver'}</Button>}
            {selectedLoanState === 'loaned' && onRelend && (person.trim() || comment.trim()) && (
              <Button type="button" variant="primary" data-loan-primary="" disabled={consultationMode || busy} onClick={handleRelend}>{busy ? 'Registrando...' : 'Devolver y prestar'}</Button>
            )}
            <Button type="button" onClick={openCamera} disabled={cameraOpen}>Abrir cámara</Button>
            <Button type="button" onClick={stopCamera} disabled={!cameraOpen}>Cerrar cámara</Button>
          </>
        )}
      </div>
    </form>
  );
}

function AccessoryToggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: () => void }) {
  return (
    <button
      className={`loan-accessory-toggle ${checked ? 'checked' : ''}`}
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onChange}
    >
      <span>{label}</span>
      <span className="app-switch" aria-hidden="true"><span /></span>
    </button>
  );
}

/** El comentario crece con el texto (hasta un tope; después scrollea adentro). */
function autoGrow(element: HTMLTextAreaElement) {
  element.style.height = 'auto';
  element.style.height = `${Math.min(element.scrollHeight + 2, 220)}px`;
}

function toggleList(items: string[], item: string) {
  return items.includes(item) ? items.filter(value => value !== item) : [...items, item];
}

async function openPreferredCamera() {
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false
    });
  } catch {
    return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  }
}

function barcodeDetectorClass(): BarcodeDetectorConstructor | undefined {
  return (window as Window & { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
}

function getLoanUiState(device?: Device): LoanUiState {
  return device ? getLoanState(device.estado) : 'unknown';
}

function normalizeStringOptions(value: unknown, fallback: string[]) {
  if (!Array.isArray(value)) return fallback;
  const items = value
    .map(item => typeof item === 'string' ? { label: item, activo: true } : item as { label?: string; nombre?: string; activo?: boolean })
    .filter(item => item && item.activo !== false)
    .map(item => String(item.label || item.nombre || '').trim())
    .filter(Boolean);
  return items.length ? items : fallback;
}

function mergeStringOptions(value: unknown, defaults: string[]) {
  const configured = normalizeStringOptions(value, []);
  const seen = new Set<string>();
  return [...defaults, ...configured].filter(item => {
    const key = item.trim().toLowerCase();
    if (SCHOOL_LEVEL_OPTIONS.some(level => level.toLowerCase() === key)) return false;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
