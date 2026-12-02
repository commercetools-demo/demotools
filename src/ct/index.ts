// @ct-demos/demotools/ct — shared commercetools "resilience" pieces: the
// trial-expired + Product-Search-disabled banners (client-renderable) and, from
// the /ct/server subpath, the detection probes + getSessionSecret. These encode
// hard-won graceful-degradation fixes so they're maintained once for every demo.

export { default as ProjectExpiredBanner } from './ProjectExpiredBanner.js';
export { default as ProductSearchDisabledBanner } from './ProductSearchDisabledBanner.js';

export {
  isCommercetoolsHostedImage,
  appendRenditionSuffix,
  type RenditionSize,
} from './image-config.js';

// The commercetools API panel — a Network-tab-style sidebar of the calls the
// storefront's server makes to commercetools. Recorder + feed route are in
// `@ct-demos/demotools/ct/server`.
export { default as CtApiPanel } from './api-trace/CtApiPanel.js';
export { useCtApiTrace } from './api-trace/useCtApiTrace.js';
export {
  TRACE_COOKIE,
  toCurl,
  redact,
  type CtApiCall,
  type CtService,
} from './api-trace/model.js';
