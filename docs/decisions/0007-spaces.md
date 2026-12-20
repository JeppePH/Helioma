# 0007 Spaces: buildings and floors as boxes on one canvas

Date: 2026-12-20 · Status: accepted (Jay)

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
