const unavailable = (fn: string) => () => {
  throw new Error(`Node "fs.${fn}" is not available in browser builds; load models via URL.`);
};

export const existsSync = (): boolean => false;
export const readFileSync = unavailable('readFileSync');
export const readFile = unavailable('readFile');
export const promises = {
  readFile: async (): Promise<never> => {
    throw new Error('Node "fs.promises.readFile" is not available in browser builds.');
  },
};

export default {
  existsSync,
  readFileSync,
  readFile,
  promises,
};
