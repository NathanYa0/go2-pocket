import type { ConnectionMode } from '../types';

export const DEFAULT_CONNECTION_MODE: ConnectionMode = 'AP';
export const MODE_LABELS: Record<ConnectionMode, string> = {
  'AP': 'Access Point (direct)',
  'STA-L': 'Local Network',
  'STA-T': 'Remote',
};

export const DEFAULT_AP_IP = '192.168.12.1';
export const LOCAL_PORT = 9991;
export const LOCAL_OFFER_PORT = 8081;
export const REMOTE_API_BASE = 'https://global-robot-api.unitree.com';
