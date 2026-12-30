/** Starts loading a route after the user signals navigation intent without changing the UI. */
export const preloadMyTeamRoute = () => import("@/pages/Home");
export const preloadAtlasRoute = () => import("@/pages/Atlas");
export const preloadFieldlineRoute = () => import("@/pages/Fieldline");
export const preloadCoachingTreeRoute = () => import("@/pages/CoachingTree");
