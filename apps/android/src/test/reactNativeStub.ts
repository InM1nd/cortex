/** Vitest stand-in for `react-native` (Flow source Node cannot parse); only what pure modules touch. */
export const Platform = {
  OS: "test",
  select<T>(options: { default?: T; [os: string]: T | undefined }): T | undefined {
    return options.default;
  },
};
