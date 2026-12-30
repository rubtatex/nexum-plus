/**
 * Everything here that the official documentation does not settle, in one place. No Coyote was at hand: check
 * these first on a real one. The rest of the protocol comes from that documentation:
 * https://github.com/dungeonlab-open/dglab-bluetooth-protocol (`coyote/v2`, `coyote/v3`), read in December 2026.
 *
 * Coyote 3.0
 * - `BALANCE`, below, is not documented as the default of the device. Setting the soft limits (`BF`) writes
 *   it too, and no value means "leave it as it is": what someone chose in the app of DG-LAB is replaced.
 * - Whether setting a strength it already has is answered (`B1`). If not, a stop at zero is reported as sent,
 *   not as confirmed, after `STOP_ATTEMPTS`.
 * - That the output ends with the last 25 ms slice received. The documentation says so in words for the 2.0 only.
 * - That a strength and the pulses of the same frame apply together.
 * - What it does with a frame that comes a little less than 100 ms after the previous one.
 *
 * Coyote 2.0
 * - Which characteristic feeds which channel: the documentation gives 0x1506 to A and 0x1505 to B.
 * - Whether the strength (0x1504) is notified after a write. It is read back instead.
 * - Whether four operations fit in 100 ms on a slow link. If not, frames are skipped and the output has gaps.
 *
 * Both
 * - Whether the services are announced, or only the name.
 * - The firmware version: the documentation gives no way to read it. The standard characteristic is tried.
 */

/** Of pulse frequency and pulse intensity, from 0 to 255. */
export const BALANCE = { frequency: 160, intensity: 0 };
