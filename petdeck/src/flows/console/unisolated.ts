import { RuntimeClientError } from '../../adapters/runtime-client.ts'

/** Retry a start/resume/dispatch action after the user explicitly accepts an
 *  unisolated non-git run. The server refuses the first attempt with this code. */
export async function withUnisolatedConsent<T>(
  action: (allowUnisolated: boolean) => Promise<T>,
  confirmText: string,
): Promise<T> {
  try {
    return await action(false)
  } catch (cause) {
    if (cause instanceof RuntimeClientError && cause.code === 'UNISOLATED_APPROVAL_REQUIRED' && window.confirm(confirmText)) {
      return action(true)
    }
    throw cause
  }
}
