import { useEffect, useEffectEvent, useState } from "react";
import * as positionsService from "../services/positions.service.js";
import * as tripsService from "../services/trips.service.js";
import { withInferredStatus } from "../tripStatus.js";
import { useApiData } from "./useApiData.js";
import { useAuth } from "./useAuth.js";
import { useLogoutOnExpiredSession } from "./useLogoutOnExpiredSession.js";

/**
 * @typedef {object} Tracking
 * @property {import("../services/trips.service.js").Trip} trip
 * @property {import("../services/positions.service.js").Position[]} positions Oldest first
 * @property {boolean} hasCurrentPosition The API still had a current position (a point less than 10 minutes old)
 */

/** Errors after which reconnecting would not help: the session, the rights or the trip itself. */
const FINAL_STATUSES = new Set([401, 403, 404]);
/** An answer that is not a stream: reconnecting would get the same one. */
const FINAL_CODES = new Set(["INVALID_RESPONSE"]);

/** Bounds of the delay before reconnecting, whatever `retry:` the stream sends. */
const MIN_RETRY_MS = 1000;
const MAX_RETRY_MS = 60_000;
/** A stream that stayed open this long, or brought a position, worked: the next cut waits the normal delay again. */
const STEADY_MS = 30_000;
/** Delay between two reads of the current position of a trip that has not left yet. */
const POLL_MS = 10_000;

/**
 * @param {number} retryMs Delay asked by the stream
 * @param {number} failures Connections in a row that failed or closed at once (1 for the first)
 * @returns {number} The delay, doubled at each failure in a row, between MIN_RETRY_MS and MAX_RETRY_MS
 */
export const reconnectDelay = (retryMs, failures) =>
    Math.min(MAX_RETRY_MS, Math.max(MIN_RETRY_MS, retryMs) * 2 ** Math.max(0, failures - 1));

/**
 * @param {string} token
 * @param {string} tripId
 * @param {AbortSignal} signal
 * @returns {Promise<Tracking>}
 */
async function loadTracking(token, tripId, signal) {
    const [trip, history, current] = await Promise.all([
        tripsService.getTrip(tripId, { signal }),
        positionsService.getPositionHistory(token, tripId, { signal }),
        positionsService.getCurrentPosition(token, tripId, { signal }),
    ]);
    return { trip, positions: addPositions(history, current ? [current] : []), hasCurrentPosition: Boolean(current) };
}

/**
 * @param {import("../services/positions.service.js").Position[]} known Oldest first
 * @param {import("../services/positions.service.js").Position[]} added
 * @returns {import("../services/positions.service.js").Position[]} Both, oldest first, each moment once
 */
function addPositions(known, added) {
    const byTime = new Map(known.map((position) => [position.ts, position]));
    for (const position of added) byTime.set(position.ts, { ...byTime.get(position.ts), ...position });
    return [...byTime.values()].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
}

/** @param {number} delayMs @param {AbortSignal} signal @returns {Promise<void>} Resolved early on abort */
function pause(delayMs, signal) {
    return new Promise((resolve) => {
        const stop = () => {
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", stop);
            resolve();
        }, delayMs);
        signal.addEventListener("abort", stop, { once: true });
    });
}

/** @param {AbortSignal} signal @returns {Promise<void>} Resolved when the tab is visible again, or on abort */
function waitUntilVisible(signal) {
    return new Promise((resolve) => {
        const done = () => {
            document.removeEventListener("visibilitychange", onChange);
            signal.removeEventListener("abort", done);
            resolve();
        };
        const onChange = () => {
            if (!document.hidden) done();
        };
        document.addEventListener("visibilitychange", onChange);
        signal.addEventListener("abort", done, { once: true });
    });
}

/**
 * Follows a trip: its positions so far, then, while it is under way, each new one as it arrives (Server-Sent Events,
 * see positions.service.js). The stream is opened again after a cut, as EventSource would do. A "planned" trip with no
 * position yet is not followed (the API allows few streams): its current position is read every POLL_MS, one request at
 * a time and not while the tab is hidden, until the first one arrives; the trip is then "in_progress" and followed.
 * @param {string} tripId
 * @returns {object} The three states of the first load (`status`, `error`, `refresh`), then `trip`, `positions` and
 *   `connection`: "connecting", "live", "reconnecting", "closed" (arrived, or not under way) or "failed"
 */
export function useTripTracking(tripId) {
    const { getToken } = useAuth();
    const initial = useApiData((signal) => loadTracking(getToken(), tripId, signal), tripId);
    const [live, setLive] = useState({ positions: [], connection: null, error: null, hasArrived: false });

    const positions = initial.data ? addPositions(initial.data.positions, live.positions) : [];
    const lastProgress = positions.findLast((position) => position.progress !== null)?.progress ?? 0;
    const trip = initial.data
        ? withInferredStatus(initial.data.trip, {
              hasPositions: positions.length > 0,
              hasCurrentPosition: initial.data.hasCurrentPosition,
              // Only matters after a refresh() once the current position has expired (live positions stay in state)
              hasLivePositions: live.positions.length > 0,
          })
        : null;
    const shouldFollow =
        initial.status === "success" &&
        trip.status === "in_progress" &&
        lastProgress < 1 &&
        !live.hasArrived &&
        !live.error;

    const shouldPoll =
        initial.status === "success" && initial.data.trip.status === "planned" && positions.length === 0 && !live.error;

    const poll = useEffectEvent(async (signal) => {
        let hasFailed = false;
        while (!signal.aborted) {
            if (document.hidden) {
                await waitUntilVisible(signal);
                continue;
            }
            try {
                // No position yet (404 POSITION_NOT_FOUND) is the normal case: null
                const position = await positionsService.getCurrentPosition(getToken(), tripId, { signal });
                if (signal.aborted) return;
                hasFailed = false;
                if (position) {
                    setLive((state) => ({
                        ...state,
                        positions: addPositions(state.positions, [position]),
                        hasArrived: state.hasArrived || position.progress === 1,
                    }));
                    return;
                }
            } catch (error) {
                if (signal.aborted) return;
                if (FINAL_STATUSES.has(error?.status)) {
                    setLive((state) => ({ ...state, connection: "failed", error }));
                    return;
                }
                // Once per series of failures: not every POLL_MS
                if (!hasFailed) console.warn("The current position could not be read, trying again", error);
                hasFailed = true;
            }
            await pause(POLL_MS, signal);
        }
    });

    const follow = useEffectEvent(async (signal) => {
        const update = (changes) => {
            if (!signal.aborted) setLive((state) => ({ ...state, ...changes(state) }));
        };
        let hasReceived = false;
        const receive = (position) => {
            hasReceived = true;
            update((state) => ({
                positions: addPositions(state.positions, [position]),
                hasArrived: state.hasArrived || position.progress === 1,
            }));
        };

        // As EventSource: the last delay the stream asked for holds for every reconnection, after a cut too
        let retryMs = positionsService.DEFAULT_RETRY_MS;
        let failures = 0;
        while (!signal.aborted) {
            const openedAt = Date.now();
            hasReceived = false;
            try {
                await positionsService.followPositions(getToken(), tripId, {
                    signal,
                    onOpen: () => {
                        update(() => ({ connection: "live" }));
                        // The stream does not send where the trip is when it opens: read it once
                        positionsService
                            .getCurrentPosition(getToken(), tripId, { signal })
                            .then((position) => position && receive(position))
                            .catch((error) => {
                                // The next position of the stream will come anyway: nothing to show for this one
                                if (!signal.aborted) console.warn("The current position could not be read", error);
                            });
                    },
                    onPosition: receive,
                    onRetry: (delayMs) => {
                        retryMs = delayMs;
                    },
                });
            } catch (error) {
                if (signal.aborted) return;
                if (FINAL_STATUSES.has(error?.status) || FINAL_CODES.has(error?.code)) {
                    update(() => ({ connection: "failed", error }));
                    return;
                }
                // A cut, a timeout or a 503: the stream is opened again after the delay
                console.warn("The live positions stopped, reconnecting", error);
            }
            if (signal.aborted) return;
            // A stream that keeps failing, or closing at once, is asked again less and less often
            failures = hasReceived || Date.now() - openedAt >= STEADY_MS ? 1 : failures + 1;
            update(() => ({ connection: "reconnecting" }));
            await pause(reconnectDelay(retryMs, failures), signal);
        }
    });

    useEffect(() => {
        if (!shouldPoll) return undefined;
        const controller = new AbortController();
        poll(controller.signal);
        return () => controller.abort();
    }, [shouldPoll, tripId]);

    useEffect(() => {
        if (!shouldFollow) return undefined;
        const controller = new AbortController();
        follow(controller.signal);
        return () => controller.abort();
    }, [shouldFollow, tripId]);

    useLogoutOnExpiredSession(live.error);

    const hasArrived = live.hasArrived || lastProgress >= 1;
    const finalTrip = trip && hasArrived && trip.status === "in_progress" ? { ...trip, status: "done" } : trip;
    // The history has no `progress`: a finished trip with positions but no known progress is shown complete
    const isFinished = finalTrip?.status === "done" && positions.length > 0;
    return {
        status: initial.status,
        error: initial.error,
        refresh: initial.refresh,
        trip: finalTrip,
        positions,
        progress: isFinished && lastProgress === 0 ? 1 : lastProgress,
        connection: shouldFollow ? (live.connection ?? "connecting") : live.error ? "failed" : "closed",
        liveError: live.error,
    };
}
