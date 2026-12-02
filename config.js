// Nexus Ethica Lead Generator – Handy-App: Einstellungen
// API_URL: URL der Bereitstellung „Handy-App Schnittstelle“ aus dem Apps-Script-Projekt (endet auf /exec).
// DESKTOP_URL: der bisherige Link zum Lead Generator am Computer (optional, für den Menüpunkt im Konto-Menü).
// FIREBASE / VAPID_KEY: siehe unten (Push-Mitteilungen).
window.NE_CONFIG = {
  API_URL: 'https://script.google.com/macros/s/AKfycbwhniJN9g68Qd-fO3lCDrd9hpLmYk9l8ghF94vaLAgG4E3s9pkpcB9PVYlywOIk3xHbaQ/exec',
  DESKTOP_URL: '',
  // H13: Push-Mitteilungen von Nexi über Firebase Cloud Messaging. Diese Werte sind öffentlich (keine Geheimnisse).
  // FIREBASE: der Block „firebaseConfig“ aus der Firebase-Konsole, VAPID_KEY: „Web-Push-Zertifikat“ (Cloud Messaging).
  FIREBASE: {
    apiKey: 'AIzaSyAeuw7xoH7OEZdQJ90gLpXFioA1aRB_C9Q',
    authDomain: 'ne-leads.firebaseapp.com',
    projectId: 'ne-leads',
    storageBucket: 'ne-leads.firebasestorage.app',
    messagingSenderId: '1048448720094',
    appId: '1:1048448720094:web:5e42f68d187af756aa764f'
  },
  VAPID_KEY: 'BPYZghn9BKegDsYr-927bT7i5_4GPJuN0-z-6xkALwcyTiL2CEnpeOzSs1fY4iha9xq468elmifbvkNEnvlRCyQ'
};
