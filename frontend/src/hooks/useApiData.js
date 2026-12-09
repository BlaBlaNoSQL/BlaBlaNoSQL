import { useEffect, useEffectEvent, useState } from "react";
import { useLogoutOnExpiredSession } from "./useLogoutOnExpiredSession.js";

/**
 * @template T
 * @typedef {object} ApiDataState
 * @property {"loading" | "success" | "error"} status
 * @property {T | null} data Set when status is "success"
 * @property {import("../services/apiClient.js").ApiError | null} error Set when status is "error"
 */

const LOADING = { status: "loading", data: null, error: null };

/**
 * Reads data from a service when the component appears, again each time `key` changes, and on demand.
 * An answer that arrives after the component is gone, or after a newer request started, is dropped.
 * @template T
 * @param {(signal: AbortSignal) => Promise<T>} load Calls a function of src/services/
 * @param {string} key Changes when the data to read changes (e.g. the search criteria)
 * @returns {ApiDataState<T> & { refresh: () => void }}
 */
export function useApiData(load, key) {
    const [state, setState] = useState(LOADING);
    const [attempt, setAttempt] = useState(0);
    const [loadedKey, setLoadedKey] = useState(key);

    // New criteria: show the loading state at once rather than the previous answer
    if (loadedKey !== key) {
        setLoadedKey(key);
        setState(LOADING);
    }

    const run = useEffectEvent((signal) => load(signal));

    useEffect(() => {
        const controller = new AbortController();
        const settle = (result) => {
            if (!controller.signal.aborted) setState(result);
        };
        run(controller.signal).then(
            (data) => settle({ status: "success", data, error: null }),
            (error) => settle({ status: "error", data: null, error }),
        );
        return () => controller.abort();
    }, [key, attempt]);

    useLogoutOnExpiredSession(state.error);

    const refresh = () => {
        setState(LOADING);
        setAttempt((count) => count + 1);
    };

    return { ...state, refresh };
}
