import { useState } from "react";
import { useLogoutOnExpiredSession } from "./useLogoutOnExpiredSession.js";

/**
 * @typedef {object} SubmitState
 * @property {"idle" | "loading" | "error" | "success"} status
 * @property {unknown} error Set when status is "error"
 */

/**
 * Runs an action when a form is sent and keeps its three states: loading, error, success.
 * A second submission is ignored while the first one is running.
 * @template T
 * @param {(values: T) => Promise<void>} action
 * @returns {SubmitState & { submit: (values: T) => Promise<void> }}
 */
export function useFormSubmit(action) {
    const [state, setState] = useState({ status: "idle", error: null });
    useLogoutOnExpiredSession(state.error);

    const submit = async (values) => {
        if (state.status === "loading") return;
        setState({ status: "loading", error: null });
        try {
            await action(values);
            setState({ status: "success", error: null });
        } catch (error) {
            setState({ status: "error", error });
        }
    };

    return { ...state, submit };
}
