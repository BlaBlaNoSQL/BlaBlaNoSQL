import { AppError } from "../utils/AppError.js";

const ROLES = ["passager", "conducteur"];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSWORD_MIN_LENGTH = 8;
// bcrypt only reads the first 72 bytes: a longer password would be silently cut (docs/securite/jwt.md)
const PASSWORD_MAX_BYTES = 72;
const NAME_MAX_LENGTH = 50;

const isString = (value) => typeof value === "string";

/** @returns {string | null} Error message, or null when valid */
function checkEmail(email) {
    if (!isString(email) || email.trim().length > 254 || !EMAIL_PATTERN.test(email.trim())) return "Invalid email";
    return null;
}

function checkPassword(password) {
    if (!isString(password) || password.length < PASSWORD_MIN_LENGTH) {
        return `Password must be at least ${PASSWORD_MIN_LENGTH} characters long`;
    }
    if (Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES)
        return `Password must be at most ${PASSWORD_MAX_BYTES} bytes long`;
    return null;
}

function checkName(name) {
    if (!isString(name) || name.trim() === "" || name.trim().length > NAME_MAX_LENGTH) {
        return `Must be 1 to ${NAME_MAX_LENGTH} characters long`;
    }
    return null;
}

/**
 * Builds a middleware that checks req.body field by field, then keeps only the checked fields (whitelist).
 * @param {Record<string, (value: unknown) => string | null>} rules
 * @returns {import("express").RequestHandler}
 */
function validateBody(rules) {
    return (req, res, next) => {
        const body = req.body ?? {};
        const details = Object.entries(rules)
            .map(([field, check]) => ({ field, message: check(body[field]) }))
            .filter(({ message }) => message !== null);
        if (details.length > 0) throw AppError.validation("Invalid payload", details);
        req.body = Object.fromEntries(Object.keys(rules).map((field) => [field, body[field]]));
        next();
    };
}

export const validateRegister = validateBody({
    email: checkEmail,
    password: checkPassword,
    firstName: checkName,
    lastName: checkName,
    role: (role) => (ROLES.includes(role) ? null : `Role must be one of: ${ROLES.join(", ")}`),
});

// Login only checks the shape: a stricter rule here would tell which accounts can exist
export const validateLogin = validateBody({
    email: checkEmail,
    password: (password) => (isString(password) && password !== "" ? null : "Password is required"),
});
