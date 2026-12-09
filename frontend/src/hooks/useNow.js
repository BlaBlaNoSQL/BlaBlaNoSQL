import { useEffect, useState } from "react";

/**
 * The current time, updated every `intervalMs`, to write "il y a 5 s" without reloading anything.
 * @param {number} intervalMs
 * @returns {number} Milliseconds since the epoch
 */
export function useNow(intervalMs) {
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), intervalMs);
        return () => clearInterval(timer);
    }, [intervalMs]);

    return now;
}
