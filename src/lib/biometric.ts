function bufferToBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToUint8Array(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function isPlatformBiometricAvailable(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

export async function createPlatformBiometricCredential(opts: {
  challenge: string;
  rpId: string;
  userId: string;
  traderId: string;
  displayName: string;
}): Promise<{
  credentialId: string;
  publicKeySpki: string;
  clientDataJSON: string;
  authenticatorData: string;
}> {
  if (!window.PublicKeyCredential || !navigator.credentials?.create) {
    throw new Error('Biometric passkeys are not supported on this device or browser.');
  }

  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge: base64UrlToUint8Array(opts.challenge),
      rp: { name: 'Kestrel Desk', id: opts.rpId },
      user: {
        id: base64UrlToUint8Array(opts.userId),
        name: opts.traderId,
        displayName: opts.displayName,
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },   // ES256 (P-256)
        { type: 'public-key', alg: -257 }, // RS256
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred',
      },
      timeout: 60_000,
      attestation: 'none',
    },
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error('Biometric enrollment was cancelled.');
  }

  const response = credential.response as AuthenticatorAttestationResponse & {
    getPublicKey?: () => ArrayBuffer | null;
    getAuthenticatorData?: () => ArrayBuffer;
  };
  const spki = response.getPublicKey?.();
  if (!spki) {
    throw new Error('This browser does not expose biometric public key material.');
  }
  const authData = response.getAuthenticatorData?.();
  if (!authData) {
    throw new Error('This browser does not expose authenticator data.');
  }

  return {
    credentialId: bufferToBase64Url(credential.rawId),
    publicKeySpki: bufferToBase64Url(spki),
    clientDataJSON: bufferToBase64Url(response.clientDataJSON),
    authenticatorData: bufferToBase64Url(authData),
  };
}

export async function getPlatformBiometricAssertion(opts: {
  challenge: string;
  rpId: string;
  credentialId: string;
}): Promise<{
  credentialId: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}> {
  if (!window.PublicKeyCredential || !navigator.credentials?.get) {
    throw new Error('Biometric login is not supported on this device or browser.');
  }

  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: base64UrlToUint8Array(opts.challenge),
      rpId: opts.rpId,
      allowCredentials: [
        {
          type: 'public-key',
          id: base64UrlToUint8Array(opts.credentialId),
        },
      ],
      userVerification: 'required',
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;

  if (!assertion) {
    throw new Error('Biometric sign-in was cancelled.');
  }

  const response = assertion.response as AuthenticatorAssertionResponse;
  return {
    credentialId: bufferToBase64Url(assertion.rawId),
    authenticatorData: bufferToBase64Url(response.authenticatorData),
    clientDataJSON: bufferToBase64Url(response.clientDataJSON),
    signature: bufferToBase64Url(response.signature),
  };
}
