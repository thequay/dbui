-- Blog schema used by the introspection tests, and the source of the bundled sample diagram.
CREATE TYPE post_status AS ENUM ('draft', 'published', 'archived');

CREATE TABLE roles (
    id bigserial PRIMARY KEY,
    name varchar(255) NOT NULL UNIQUE
);

CREATE TABLE users (
    id bigserial PRIMARY KEY,
    name varchar(255) NOT NULL,
    email varchar(255) NOT NULL UNIQUE,
    email_verified_at timestamp,
    created_at timestamp NOT NULL DEFAULT now()
);
COMMENT ON TABLE users IS 'Application accounts';
COMMENT ON COLUMN users.email IS 'Login identity, unique';

CREATE TABLE role_user (
    role_id bigint NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, user_id)
);

CREATE TABLE categories (
    id bigserial PRIMARY KEY,
    parent_id bigint REFERENCES categories (id) ON DELETE SET NULL,
    name varchar(255) NOT NULL
);

CREATE TABLE posts (
    id bigserial PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    category_id bigint REFERENCES categories (id) ON DELETE SET NULL,
    title varchar(255) NOT NULL,
    status post_status NOT NULL DEFAULT 'draft',
    published_at timestamp
);
CREATE INDEX posts_status_published_at_index ON posts (status, published_at);

CREATE TABLE comments (
    id bigserial PRIMARY KEY,
    post_id bigint NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    body text NOT NULL,
    created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE tags (
    id bigserial PRIMARY KEY,
    name varchar(255) NOT NULL UNIQUE
);

CREATE TABLE post_tag (
    post_id bigint NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
    tag_id bigint NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, tag_id)
);

CREATE VIEW published_posts AS
    SELECT id, title, published_at FROM posts WHERE status = 'published';
