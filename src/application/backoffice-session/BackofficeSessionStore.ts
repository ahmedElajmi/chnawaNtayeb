import type { CloudStatus, BackofficeSessionGateway, BackofficeLoginResult, FinalizedBackofficeLogin } from '../ports';
import { Store } from '../store';

export interface BackofficeSessionState {
  /** 'checking' while the server verifies a stored session. */
  status: 'checking' | 'signed-in' | 'signed-out';
  cloudStatus: CloudStatus;
}

/** Admin (super-admin) session, always confirmed by the server. */
export class BackofficeSessionStore extends Store<BackofficeSessionState> {
  constructor(
    private readonly gateway: BackofficeSessionGateway,
    /** Called once the admin can write to the database (e.g. seeds an empty catalog) */
    private readonly onCloudConnected: () => Promise<void> = async () => {}
  ) {
    super({ status: gateway.hasStoredSession() ? 'checking' : 'signed-out', cloudStatus: 'local-only' });
  }

  /** Verifies a session stored by a previous visit. */
  async restoreSession(): Promise<void> {
    if (!this.gateway.hasStoredSession()) {
      this.setState({ status: 'signed-out' });
      return;
    }
    const valid = await this.gateway.verifySession();
    this.setState({ status: valid ? 'signed-in' : 'signed-out' });
    if (valid) this.signedIn(await this.gateway.connectCloud());
  }

  /** Checks the credentials with the server. A PRIVILEGED enrolled account gets an
   *  MFA challenge instead of a token (Lot 3): that result is handed back untouched
   *  and the login completes through `finalizeMfaLogin` (no session exists before
   *  the second factor). A plain account signs in right away. */
  async login(username: string, password: string): Promise<BackofficeLoginResult> {
    const result = await this.gateway.login(username, password);
    if (result.ok === true) this.signedIn(result.cloud);
    return result;
  }

  /** Completes the login of a privileged account: the second factor is verified
   *  by the SERVER against the single-use challenge — nothing is decided here. */
  async finalizeMfaLogin(challenge: string, code: string): Promise<FinalizedBackofficeLogin> {
    const result = await this.gateway.finalizeMfaLogin(challenge, code);
    if (result.ok) this.signedIn(result.cloud);
    return result;
  }

  /** The login succeeded (credentials checked by the server). */
  signedIn(cloudStatus: CloudStatus): void {
    this.setState({ status: 'signed-in', cloudStatus });
    if (cloudStatus === 'connected') this.onCloudConnected().catch(() => {});
  }

  async logout(): Promise<void> {
    this.setState({ status: 'signed-out', cloudStatus: 'local-only' });
    await this.gateway.logout().catch(() => {});
  }
}
