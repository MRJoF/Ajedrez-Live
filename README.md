# Ajedrez Live

Sigue una partida de Lichess y la muestra como **Live Activity** en el iPhone (pantalla de bloqueo y Dynamic Island) usando ActivitySmith.

- `seguir.js`: escucha el stream de Lichess y actualiza la Live Activity con cada jugada.
- `.github/workflows/seguir.yml`: lo corre en GitHub Actions. Se lanza desde la app **Ajedrez App** (Scriptable) con el botón 📲.

Necesita el secreto `ACTIVITYSMITH_API_KEY` en *Settings → Secrets and variables → Actions*.
