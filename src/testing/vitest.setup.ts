import { Float16Array } from '@petamoriken/float16';

// Browsers decode Zarr <f2 arrays with the native Float16Array. Node 20 does not have it, so zarrita needs a polyfill.
globalThis.Float16Array ??= Float16Array as unknown as Float16ArrayConstructor;
