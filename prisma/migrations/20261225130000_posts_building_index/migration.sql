-- Every list, count and lookup of posts starts with the building (postVisibilityWhere()),
-- and the table had no index on it. This changes no data.

-- CreateIndex
CREATE INDEX "posts_building_id_idx" ON "posts"("building_id");
