// Used by the window and Bun, so it must import nothing.
// A key fetch() can't put in a header would throw with the value.
const KEY_SHAPE = /^[\x21-\x7e]{1,200}$/;
export const isKeyShaped = (key: string): boolean => KEY_SHAPE.test(key);
