# 0007 Spaces: buildings and floors as boxes on one canvas

Date: 2026-12-20 · Status: accepted (Jay), brightness and picking a space changed by 0012

**What.** A space is a named box on the stage (a building, a floor, a garage). A strip belongs to the space
whose box holds its centre; a zone is made in one space. Existing projects have no spaces: the whole stage
is one, and nothing changes until the first box is drawn.

**Lights.** Each space has its own on/off and brightness. Without a scene of its own a space follows the
house: the house scene is drawn across every box as one canvas (so a chase can run from building to building),
dimmed by the house brightness and then the space's. With a scene of its own (picked by hand or by the space's
own mode) the scene is drawn inside the box, in the box's coordinates and north, so any scene from the shared
library fits any floor; then only the space's brightness counts, and the house's on/off still turns it off.

**Why one canvas.** Jay chose boxes side by side over a page per space: one overview, and content may span spaces
when wanted.

**Update 2026-12-21: no stage (Jay).** Drawing a space past the stage grew the stage, which stretched the house
scene over everything. Jay chose to drop the stage instead of making it resizable: every space now draws the house
scene inside its own box too, the same way as a scene of its own, so adding or moving a space never changes another.
A chase no longer runs from building to building. The map shows no stage outline once a project has spaces, and the
content image covers the box around all spaces. `stage` stays in the file only as the frame for projects without
spaces and for strips outside every space.
