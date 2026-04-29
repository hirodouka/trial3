# PakiSHIP - Mobile Suite

Welcome to the unified workspace for the PakiSHIP Mobile Application architecture. This project binds the client application code seamlessly with an optimized query processor.

---

## 📁 Repository Map

* **`pakiship_fe-mobile/`**: React Native (Expo) graphical workspace.
* **`pakiship_be-mobile/`**: NestJS Server engine configured over secure API integrations.

---

## 🛠️ Boot Steps (Bash)

### Terminal A - Node API Server
```bash
cd pakiship_be-mobile
npm install
npm run build
npm run start
```

### Terminal B - Native Bundle
```bash
cd pakiship_fe-mobile/pakiship_mobile_fe-main
npm run setup
npm start
```
