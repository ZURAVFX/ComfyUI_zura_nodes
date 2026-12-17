# Core workbench

One workbench, one active workflow. The editor's source, result and mask should be the brightest objects on screen. The normal ComfyUI view is unchanged.

- A permanent context line replaces the duplicated mode name in the composer. The left rail carries the full mode names; a menu replaces it below 760 CSS pixels.
- The setup control reflects the current mode's check, not a promise of a successful render. On wide displays the inspector opens for initial blockers. Once dismissed it does not reopen on every keystroke or status poll. Below 1020 CSS pixels it is a separate sheet.
- The stage frame marks appear only with no source or on the video introduction. The brush stays registered to the actual rendered source canvas, not the surrounding stage.
- Setup, source, graph, brush, prompt, credentials and return controls keep their original handlers and IDs. This is a presentation layer; it cannot submit an image, start a transfer, open a provider, or change a workflow.
- Check the standalone Core entry in a clean browser at desktop and compact widths. Verify every full mode name, the inspector toggle, tab and escape navigation, source selection and the first brush stroke. Confirm that no source, mask or prompt is lost when a sheet closes. Test model installation and real provider output separately.

Design review method: [Unslop](https://heydamir.design/unslop) by [Damir Sokolovsky (@heydamir)](https://x.com/heydamir), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Adapted the review principles for a desktop motion workbench; the interface and line icons are original.
