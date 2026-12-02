import { SeaPeopleError } from "./api.mts";

// Signal K supplies the namespace, timestamps and debug enable/disable control.
export type Logger = {
  debug(message: string): void;
  error(message: string): void;
};
export const quietLogger: Logger = { debug() {}, error() {} };

export function diagnosticError(error: unknown) {
  // SeaPeopleError contains only locally generated messages and allowlisted API
  // codes. Arbitrary Tracks, filesystem and transport errors may contain secrets.
  return error instanceof SeaPeopleError
    ? error.message
    : "Unexpected local error (details omitted)";
}
