import { useEffect, useState } from "react";
import { getHealth } from "../services/health.service.js";

/**
 * @typedef {object} HealthState
 * @property {"loading" | "success" | "error"} status
 * @property {import("../services/health.service.js").HealthReport | null} report Set when status is "success"
 * @property {import("../services/apiClient.js").ApiError | null} error Set when status is "error"
 * @property {Date | null} checkedAt When the API last answered or failed
 */

/** @type {HealthState} */
const LOADING = { status: "loading", report: null, error: null, checkedAt: null };

/**
 * State of the API and of its databases, checked when the component appears and on demand.
 * @returns {HealthState & { refresh: () => void }}
 */
export function useHealth() {
    const [state, setState] = useState(LOADING);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        // A check that was cancelled (component gone, or a newer check started) has nothing to show
        const settle = (result) => {
            if (!controller.signal.aborted) setState({ ...result, checkedAt: new Date() });
        };
        getHealth({ signal: controller.signal }).then(
            (report) => settle({ status: "success", report, error: null }),
            (error) => settle({ status: "error", report: null, error }),
        );
        return () => controller.abort();
    }, [attempt]);

    const refresh = () => {
        setState(LOADING);
        setAttempt((count) => count + 1);
    };

    return { ...state, refresh };
}
