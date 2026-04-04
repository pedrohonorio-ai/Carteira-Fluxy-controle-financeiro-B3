import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '@/firebase-applet-config.json';

const rawKey = (import.meta.env.VITE_FIREBASE_API_KEY as string) || 
               localStorage.getItem('FIREBASE_API_KEY_MANUAL') || 
               firebaseConfig.apiKey;

export let isFirebaseConfigured = !!rawKey && 
  rawKey !== "TODO_KEYHERE" && 
  rawKey !== "" &&
  rawKey.length > 10; // Basic validation to ensure it's a real key

const firebaseConfigWithEnv = {
  ...firebaseConfig,
  apiKey: rawKey
};

if (!isFirebaseConfigured) {
  console.warn("Firebase API Key is missing or invalid. Please set VITE_FIREBASE_API_KEY in the Settings menu (Environment Variables).");
}

let app: any = null;
let db: any = null;
let auth: any = null;
let googleProvider: any = null;

try {
  if (isFirebaseConfigured) {
    app = initializeApp(firebaseConfigWithEnv);
    db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
    auth = getAuth(app);
    googleProvider = new GoogleAuthProvider();
  }
} catch (error) {
  console.error("Firebase initialization failed:", error);
  isFirebaseConfigured = false;
}

// Ensure exports are never undefined to prevent top-level crashes in other modules
const finalDb = db || ({} as any);
const finalAuth = auth || ({ currentUser: null, onAuthStateChanged: () => () => {} } as any);
const finalGoogleProvider = googleProvider || ({} as any);

export { app, finalDb as db, finalAuth as auth, finalGoogleProvider as googleProvider };
