// @ct-demos/demotools/ct/server — server-only commercetools resilience helpers.
// Keep out of 'use client' files (these read server env / do server fetches).

export { getSessionSecret } from './session-secret.js';

export {
  isProjectExpiredError,
  isProjectExpired,
  markProjectExpiredFromError,
  checkProjectActive,
  getProjectStatus,
  resetProjectStatusCache,
  type ProjectStatus,
} from './project-status.js';

export {
  isProductSearchDisabledError,
  createProductSearchStatus,
  type ProductSearchStatus,
} from './product-search.js';

export {
  ctTraceMiddleware,
  createCtTraceRoute,
  currentTraceId,
  recordCtCall,
  traceStore,
  ctApiPanelEnabled,
  type RecordInput,
} from './api-trace.js';
export * as ctApiTraceModel from '../api-trace/model.js';
