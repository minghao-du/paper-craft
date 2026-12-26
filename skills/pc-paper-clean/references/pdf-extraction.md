# PDF figure extraction

Use `pdfimages -list <paper.pdf>` first. It reports the page, image number, dimensions, color space and encoding. Prefer images with dimensions suitable for a figure and ignore 1-pixel masks, tiny glyph sprites and repeated logos.

Run the bundled helper with an explicit output directory:

```sh
scripts/extract_pdf_images.sh paper.pdf paper.figures
```

The helper refuses a missing input, creates the output directory, writes `inventory.txt`, and invokes `pdfimages -png -j`. `-j` preserves JPEG streams when possible. The extracted filenames are implementation details. Rename selected files to stable `figure-XX` names only after matching them to captions.

If `pdfimages` is unavailable, do not install software automatically. Report the dependency and use an existing HTML/image export when provided. `pdftoppm` can create page previews for manual matching, but page previews are not equivalent to extracted source figures and should be labeled as such.
