/**
 * Returns the API health status.
 * @type {import("express").RequestHandler}
 */
export function getHealth(req, res) {
    res.status(200).json({ status: "ok" });
}
