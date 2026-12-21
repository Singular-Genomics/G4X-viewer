import { Float16Array } from '@petamoriken/float16';

// Node 20 has no Float16Array
globalThis.Float16Array ??= Float16Array as unknown as Float16ArrayConstructor;
