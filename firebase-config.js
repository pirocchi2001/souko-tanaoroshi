// firebase-config.js — 端末PWA・母艦で共通の Firebase 設定
// Firebaseコンソール →「プロジェクトの設定」→「マイアプリ」の値に置き換える
export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyCosJbybVzbsScAuTkDzN29_XJbDtt5OOk',
  authDomain: 'souko-tanaoroshi.firebaseapp.com',
  projectId: 'souko-tanaoroshi',
};

// ログイン用のメールアドレス（固定）。画面ではパスワードだけを入力する。
// Firebase コンソール → Authentication で、このメールとパスワードのユーザーを1つ作っておく
export const LOGIN_EMAIL = 'tanaoroshi@example.com';

export const FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/10.12.2';

// 暗号キー（合言葉）から鍵を作るときの固定値。全端末・母艦で同じ値を使う。
// 公開しても安全だが、一度運用を始めたら変更しないこと（変えると過去データが読めなくなる）
export const CRYPTO_SALT = 'tanaoroshi-v1:1aebf99d546218fc109d4787830d2932';
