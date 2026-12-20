---
'@ntcore-ts/client': patch
---

Reduce per-message overhead when receiving data:

- Reuse value-validation schemas instead of rebuilding them on every incoming value update.
- Parse each incoming JSON topic value once instead of twice.
- Pending `publish` and `setProperties` calls now settle from the socket's already-parsed messages instead of each re-parsing every text frame, which was costly at startup and on reconnect when many topics publish at once.
