// Types for the vendored legacy image-type detector (`image-type.cjs`).
declare function imageType(input: Uint8Array): { ext: string; mime: string } | null
export = imageType
