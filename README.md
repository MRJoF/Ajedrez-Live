# Ajedrez Live

Sigue una partida de Lichess y la muestra como **Live Activity** en el iPhone (pantalla de bloqueo y Dynamic Island) usando ActivitySmith.

- `seguir.js`: escucha el stream de Lichess y actualiza la Live Activity con cada jugada.
- `.github/workflows/seguir.yml`: lo corre en GitHub Actions. Se lanza desde la app **Ajedrez App** (Scriptable) con el botón 📲.

Necesita el secreto `ACTIVITYSMITH_API_KEY` en *Settings → Secrets and variables → Actions*.

## Favoritos (como Apple Sports)

- `vigilante.js` + `.github/workflows/vigilante.yml`: vigila las 24 h a los jugadores y torneos de `favoritos.json` y crea una tarjeta por partida en vivo (máximo 4).
- `.github/workflows/guardar-favoritos.yml`: la app guarda tu lista de favoritos aquí.
- `seguir.yml` sigue sirviendo para seguir cualquier partida a mano (botón 📲).
