/**
 * Rules for a new sync password. The server only ever sees encrypted data, so
 * the password is all that protects it if the database leaks. Passwords set
 * before this rule keep working.
 */
export const MIN_PASSWORD_LENGTH = 12;

/** What's wrong with a new password, or null if it's fine */
export function checkNewPassword(password: string): string | null {
	if (password.length < MIN_PASSWORD_LENGTH) {
		return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
	}
	if (new Set(password).size < 5) return 'Password is too repetitive';
	return null;
}
