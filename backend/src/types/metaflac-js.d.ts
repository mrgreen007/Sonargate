declare module 'metaflac-js' {
  class Metaflac {
    constructor(_filePath: string);
    setTag(_tagLine: string): void;
    save(): void;
    getAllTags(): string[];
  }
  export default Metaflac;
}
