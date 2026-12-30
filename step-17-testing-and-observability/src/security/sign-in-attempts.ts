import { DurableObject, env } from "cloudflare:workers";

const WINDOW_MS = 60_000;
export const SIGN_IN_ATTEMPT_LIMIT = 10;

type Attempts = { windowStart: number; count: number };

/**
 * Counts sign-in and sign-up attempts for one network address. There is no
 * company yet at sign-in, so the address is the only key we have.
 *
 * This replaced Cloudflare's rate limit binding, which counts loosely: on the
 * live server it let a burst of 40 password attempts through. One Durable
 * Object handles its calls in order, so the eleventh is always refused.
 */
export class SignInAttempts extends DurableObject<Env> {
  async allow(now = Date.now()): Promise<boolean> {
    const saved = await this.ctx.storage.get<Attempts>("attempts");
    const current = saved && now - saved.windowStart < WINDOW_MS ? saved : { windowStart: now, count: 0 };
    if (current.count >= SIGN_IN_ATTEMPT_LIMIT) return false;
    await this.ctx.storage.put("attempts", { ...current, count: current.count + 1 });
    if (current.count === 0) await this.ctx.storage.setAlarm(now + WINDOW_MS);
    return true;
  }

  /** Addresses are personal data, so nothing is kept once the minute is over. */
  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

/** One IPv6 customer usually holds a whole /64, so all of it shares one count. */
export function addressKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head = "", tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(zeros).fill("0"), ...right];
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

export function getSignInAttempts(ip: string): DurableObjectStub<SignInAttempts> {
  return env.SIGN_IN_ATTEMPTS.getByName(addressKey(ip)) as DurableObjectStub<SignInAttempts>;
}
