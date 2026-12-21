import type { PortSpec } from '@transcoda/sdk';
import { z } from 'zod';

export const filePort: PortSpec = { id: 'file', label: 'File', type: 'file' };
export const languageInput: PortSpec = {
  id: 'language',
  label: 'Original language',
  type: 'data:language',
  required: false,
};
/**
 * A two-way branch. The ids `pass` and `else` are stored in saved graphs and never change; people
 * read "Yes" (the pass side) and "No" (the else side).
 */
export const passElse: PortSpec[] = [
  { id: 'pass', label: 'Yes', type: 'file' },
  { id: 'else', label: 'No', type: 'file' },
];
export const LanguageCodeSchema = z.string().regex(/^([a-z]{2,3}|unknown)$/);

/**
 * Schema marker for the editor: show the field only while each named setting has the given
 * value (its default when unset). The engine ignores it; a hidden field keeps its value.
 */
export const SHOW_WHEN = 'x-transcoda-show-when';

/**
 * Schema marker for the editor: an enum option that needs something this server may lack, as
 * option → need. The one need is `vulkan` (a GPU where libplacebo runs, `capabilities.vulkan`);
 * the editor shows such an option unavailable, with the reason, where it is missing. Validation
 * refuses it all the same.
 */
export const OPTION_NEEDS = 'x-transcoda-option-needs';
