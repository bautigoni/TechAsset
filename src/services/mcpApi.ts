import { apiGet, apiSend } from './apiClient';

/** Un asistente de IA conectado con la cuenta de la persona. */
export interface AiConnection {
  id: number;
  /** oauth = se conectó entrando con su cuenta; personal = usa un código generado acá. */
  kind: 'oauth' | 'personal';
  name: string;
  canWrite: boolean;
  createdAt: string;
  lastUsedAt: string;
}

export const getAiConnections = () => apiGet<{ ok: true; url: string; items: AiConnection[] }>('/api/mcp/connections');

/** El código se devuelve una sola vez: en la base queda solo el hash. */
export const createAiToken = (name: string, canWrite: boolean) =>
  apiSend<{ ok: true; token: string; items: AiConnection[] }>('/api/mcp/connections', 'POST', { name, canWrite });

export const revokeAiConnection = (id: number) =>
  apiSend<{ ok: true; items: AiConnection[] }>(`/api/mcp/connections/${id}`, 'DELETE');
