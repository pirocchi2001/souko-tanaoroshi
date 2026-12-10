// lib/firebase.js の元。端末(outbox.js)・母艦(mother.html)で使う関数だけを1本にまとめる
// （app/firestore/auth を別ファイルにすると内部の登録表が分かれて動かないため1本にする）
export { initializeApp } from 'firebase/app';
export {
  initializeFirestore, getFirestore, memoryLocalCache, doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, writeBatch,
  collection, query, where, orderBy, limit, onSnapshot, serverTimestamp, increment, Timestamp,
} from 'firebase/firestore';
export {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged, setPersistence, indexedDBLocalPersistence,
} from 'firebase/auth';
