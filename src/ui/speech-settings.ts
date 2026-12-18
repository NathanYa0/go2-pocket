/**
 * SPEECH RECORDING STANDING REQUIREMENT — developer switch.
 * Set to false to allow recording in any posture. This only disables the
 * recording gate; motion execution still confirms standing before moving.
 * Default: block recording (red notice) unless fresh robot telemetry confirms
 * standing and stationary. Missing/stale telemetry also blocks recording.
 */
export const REQUIRE_STANDING_FOR_SPEECH = true;
