import { redisClient } from "../config/redis.js";

/** Counting window, in seconds: a counter disappears 15 minutes after the first attempt. */
export const LOGIN_WINDOW_SECONDS = 900;

const ipKey = (ip) => `login:attempts:${ip}`;
const emailKey = (emailHmac) => `login:attempts:email:${emailHmac}`;

/**
 * Login attempt counters in Redis (docs/bases/redis.md). The email is never stored: callers pass its HMAC.
 * @param {() => ReturnType<typeof import("redis").createClient> | undefined} getClient Read at call time
 */
export function createLoginAttemptModel(getClient) {
    return {
        /**
         * Counts one attempt for the IP and for the email, in one round trip, before the account is read:
         * a known and an unknown email must be counted alike, or the 429 would reveal which accounts exist.
         * The window starts at the first attempt only (EXPIRE NX), so retrying does not extend it.
         * @param {string} ip Client address (req.ip, with trust proxy set)
         * @param {string} emailHmac HMAC-SHA256 of the normalized email
         * @returns {Promise<{ ip: number, email: number }>} Attempts in the current window, this one included
         */
        async register(ip, emailHmac) {
            const [ipCount, , emailCount] = await getClient()
                .multi()
                .incr(ipKey(ip))
                .expire(ipKey(ip), LOGIN_WINDOW_SECONDS, "NX")
                .incr(emailKey(emailHmac))
                .expire(emailKey(emailHmac), LOGIN_WINDOW_SECONDS, "NX")
                .exec();
            return { ip: ipCount, email: emailCount };
        },

        /**
         * Clears the email counter after a successful login. The IP counter is kept on purpose:
         * an attacker owning one account could otherwise reset the limit between two guesses.
         * @param {string} emailHmac
         */
        async resetEmail(emailHmac) {
            await getClient().del(emailKey(emailHmac));
        },
    };
}

export const loginAttemptModel = createLoginAttemptModel(() => redisClient);
