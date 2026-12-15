importScripts("https://www.gstatic.com/firebasejs/13.5.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/13.5.0/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyANggMBgJtkiAH03GH9hbn9zHZEJkijoAI",
  authDomain: "saaty-3e23c.firebaseapp.com",
  projectId: "saaty-3e23c",
  storageBucket: "saaty-3e23c.firebasestorage.app",
  messagingSenderId: "139590698353",
  appId: "1:139590698353:web:36e1e73b38203653a7a2d0"
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const title = payload?.notification?.title || "ساعتي";
  const options = {
    body: payload?.notification?.body || "يوجد تحديث جديد في حجوزات ساعتي.",
    icon: "https://raw.githubusercontent.com/amrkh153/saaty/main/Gemini_Generated_Image_im5aj0im5aj0im5a.png",
    data: payload?.data || {}
  };

  self.registration.showNotification(title, options);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ("focus" in client) return client.focus();
      }
      if (clients.openWindow) return clients.openWindow("./");
    })
  );
});
