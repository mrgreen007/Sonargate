declare module 'metaflac-js' {
  class Metaflac {
    constructor(_filePath: string);
    padding: Buffer | null;
    setTag(_tagLine: string): void;
    removeTag(_name: string): void;
    getTag(_name: string): string;
    save(): void;
    getAllTags(): string[];
    getPicturesSpecs(): any[];
    importPictureFromBuffer(_picture: Buffer): void;
  }
  export default Metaflac;
}
