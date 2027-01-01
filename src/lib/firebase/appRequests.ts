/**
 * The site moves a guest's app requests (Inspirations) into the account they sign in to. Studio has no such requests, so
 * these do nothing; auth.ts stays the same code as the site's.
 */
export type RequestFields = Record<string, never>;
export async function stampRequestsWithEmail(_uid: string, _email: string): Promise<number> {
  return 0;
}
export function saveHandoffNotice(_kept: number, _overLimit: number): void {}
export async function takeGuestRequests(_guestUid: string): Promise<RequestFields[]> {
  return [];
}
export async function placeRequests(_taken: RequestFields[]): Promise<{ placed: number; alreadyAsked: number; overLimit: number }> {
  return { placed: 0, alreadyAsked: 0, overLimit: 0 };
}
