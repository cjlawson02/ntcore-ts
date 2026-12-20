---
'@ntcore-ts/client': patch
---

Reject pending publishes on disconnect and clean up timed-out publishers so a late announcement cannot reactivate them.

`setProperties` now also rejects on disconnect and listens for its acknowledgement on the connection that delivered it, so it no longer misses the ack after a reconnect.
