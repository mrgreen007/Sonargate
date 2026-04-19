declare module 'metaflac-js' {
  class Metaflac {
    constructor(filePath: string);
    setTag(tagLine: string): void;
    save(): void;
    getAllTags(): string[];
  }
  export default Metaflac;
}
