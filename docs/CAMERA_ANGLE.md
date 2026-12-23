# Change camera angle

Choose a continuous shot and start with a two-second trim. Check the first, middle and last frames against the source before committing a take.

## Local camera for people and scene changes

**LTX 2.5 · Camera** builds a scene from your clip using Depth Anything 3. Set up the view, add camera keyframes and review the camera preview before rendering. If the subject jumps or the guide has large gaps, reduce the move. LTX can invent details and may follow a subtle camera move loosely. Check faces, text and edges in the rendered take.

## Local product orbit

Choose **Product orbit** for a steady shot of a centred bottle, watch or other rigid subject. Select left or right and a total arc from 1° to 8°. Start at 6° and reduce the angle if the silhouette stretches. The move eases between two positions either side of the source view.

This method uses up to five depth samples from the trim and reprojects each original frame. The centre of the picture anchors the move. A fixed crop keeps the edges filled. The arc is approximate. It cannot reveal the back of a product or reconstruct a hidden background. Inspect glass, reflections, fine edges and lettering, especially if the product moves across the frame.

The output keeps the selected frame count, frame rate and audio when present. Silent clips work too. Local camera trims allow up to five seconds and 361 frames. Product orbit also limits the total output to 260 megapixels across all frames. Shorten the trim or lower the resolution to stay within that limit.

## Cloud camera

**MiniMax H3 Max Camera** animates one source frame. Switching from Product orbit carries over the direction and angle. The cloud model generates the path and performance and may change the product or its lettering. Use Local when you need the original movement.

The separate [H3 CrossView workflow](H3_CAMERA.md) uses an approved camera still and a source performance.
