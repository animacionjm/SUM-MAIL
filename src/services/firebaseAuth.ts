import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.modify'];

const provider = new GoogleAuthProvider();
for (const scope of GMAIL_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({ prompt: 'select_account' });

let isSigningIn = false;
let activeGoogleEmail: string | null = null;
const googleTokensByEmail = new Map<string, string>();

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: (user: User | null) => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      const emailKey = (user.email || '').toLowerCase();
      const token = googleTokensByEmail.get(emailKey) || null;
      if (token) {
        activeGoogleEmail = emailKey;
        onAuthSuccess?.(user, token);
      } else if (!isSigningIn) {
        onAuthFailure?.(user);
      }
    } else if (!isSigningIn) {
      onAuthFailure?.(null);
    }
  });
};

export const googleSignIn = async (): Promise<{
  user: User;
  accessToken: string;
} | null> => {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        'No se obtuvo un token de acceso de Google. Verifica los permisos solicitados.'
      );
    }
    const emailKey = (result.user.email || '').toLowerCase();
    if (emailKey) {
      googleTokensByEmail.set(emailKey, credential.accessToken);
      activeGoogleEmail = emailKey;
    }
    return { user: result.user, accessToken: credential.accessToken };
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = (email?: string | null): string | null => {
  const key = (email || activeGoogleEmail || '').toLowerCase();
  if (!key) return null;
  return googleTokensByEmail.get(key) || null;
};

export const setActiveGoogleEmail = (email: string | null) => {
  activeGoogleEmail = email ? email.toLowerCase() : null;
};

export const removeGoogleAccountToken = (email: string) => {
  const key = email.toLowerCase();
  googleTokensByEmail.delete(key);
  if (activeGoogleEmail === key) {
    activeGoogleEmail = null;
  }
};

export const clearAccessToken = () => {
  googleTokensByEmail.clear();
  activeGoogleEmail = null;
};

export const logout = async () => {
  await auth.signOut();
  clearAccessToken();
};
