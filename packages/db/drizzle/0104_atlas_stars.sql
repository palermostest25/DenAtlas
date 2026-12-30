-- Repositories the owner's stars were checked for, so none is starred twice.
CREATE TABLE atlasStars (
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  repo TEXT NOT NULL,
  state TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  PRIMARY KEY (owner, repo)
);
