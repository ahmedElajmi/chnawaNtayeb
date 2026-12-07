import type { BackofficeSessionGateway } from '@/application';
import {
  finalizeMfaLoginBackoffice,
  getBackofficeToken,
  loginBackoffice,
  logoutBackoffice,
  verifyBackofficeSession,
} from '@/infrastructure/http/backofficeAuth';

/** Admin session checked by our server: every data write carries this session. */
export const backofficeSessionHttpGateway: BackofficeSessionGateway = {
  login: loginBackoffice,
  finalizeMfaLogin: finalizeMfaLoginBackoffice,
  hasStoredSession: () => Boolean(getBackofficeToken()),
  verifySession: () => verifyBackofficeSession(),
  connectCloud: async () => ((await verifyBackofficeSession()) ? 'connected' : 'local-only'),
  logout: () => logoutBackoffice(),
};
