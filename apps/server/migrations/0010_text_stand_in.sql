-- Whether a post's words were only a stand-in for its own (an image description, where a post is shown without its
-- caption). The layout-change check counts such a post as arriving without its own words, so the stand-ins cannot
-- hide a caption reader that has stopped working.
ALTER TABLE item ADD COLUMN text_stand_in INTEGER NOT NULL DEFAULT 0;
