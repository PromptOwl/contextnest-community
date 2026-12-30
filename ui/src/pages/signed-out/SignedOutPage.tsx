/**
 * /signed-out: where Chat in a pane goes when nobody is signed in
 * (lib/page-frame.ts). The program around the pane sees this address and
 * signs the person in again. Anybody can open it, signed in or not, so it
 * says only what is true for both, and it reads nothing from its address.
 */
export function SignedOutPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-6 text-center">
      <h1 className="text-sm font-medium">Chat opens when you are signed in</h1>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground">If Chat did not open, sign in again where you opened it.</p>
    </main>
  );
}
