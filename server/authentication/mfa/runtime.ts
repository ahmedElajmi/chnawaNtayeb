import { DEFAULT_MFA_POLICY, type MfaPolicy, type MfaServiceDeps } from './ports';

/** The ONE production/test wiring of the U2 MFA runtime into an `AuthHttpDeps` world.
 *
 * The independent audit (D-1) caught exactly the failure mode this helper prevents: the
 * production world in `app.ts` built an MFA service that was never bound into the U2
 * world handed to `authHttpRoutes`, so the login route answered through the no-MFA
 * fallback and a PRIVILEGED account could obtain a full session with the password
 * alone. Production and the E2E harness MUST share this single binding.
 *
 * Binding contract:
 * - an already-bound world (injected test world) is returned untouched;
 * - without an MFA repository there is NO runtime (`null`): the MFA HTTP surface is
 *   503 fail-closed and the backoffice gate refuses — AND the U3 privilege oracle is
 *   still bound on the world so the historical login REFUSES every privileged account
 *   (unprovable = required; `undefined` oracle = fail-closed true);
 * - the encryption key may be `null` (unconfigured deployment): the runtime mounts and
 *   the challenge flow works, but every secret operation fails closed — a privileged
 *   login can never finalize. */
export function bindMfaRuntime(
  deps: {
    mfa?: MfaServiceDeps;
    mfaRepository?: import('./ports').MfaRepository;
    privilegedOf?: (userId: string) => Promise<boolean>;
  },
  options: {
    key?: Buffer | null;
    privilegedOf?: (userId: string) => Promise<boolean>;
    issuer?: string;
    /** Deployment-window policy overrides (Lot 3): ONLY the deployment composes them
     *  (validated at startup), never a client decision. Defaults stay fail-safe. */
    policy?: Partial<MfaPolicy>;
  }
): MfaServiceDeps | null {
  if (deps.mfa) return deps.mfa; // already bound (injected world) — never a second runtime
  // The privilege oracle rides the world EVEN WITHOUT a runtime: the no-runtime login
  // path (`loginWithoutMfa`) refuses every privileged account through it.
  deps.privilegedOf ??= options.privilegedOf ?? (async () => true); // unprovable = refused
  const repository = deps.mfaRepository;
  if (!repository) return null; // no runtime: MFA surface 503, backoffice gate refuses
  const mfa: MfaServiceDeps = {
    repository,
    key: options.key ?? null, // absent key = fail-closed on every secret operation
    privilegedOf: options.privilegedOf ?? (async () => true),
    issuer: options.issuer ?? 'Chnawa Ntayeb',
    policy: { ...DEFAULT_MFA_POLICY, ...options.policy },
  };
  deps.mfa = mfa;
  return mfa;
}
