/// <reference types="vite/client" />
import 'vue-router';
import type { ViewAccess } from './router/index.ts';

declare module 'vue-router' {
  interface RouteMeta {
    access: ViewAccess;
    /** The page of the navigation it belongs to, when it is not there itself. */
    section?: string;
    /** The page above it, with the same parameters, when that is not the one of the navigation. */
    parent?: string;
  }
}
