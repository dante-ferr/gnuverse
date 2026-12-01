import * as migration_20261014_224435 from './20261014_224435';
import * as migration_20261014_224856_storage from './20261014_224856_storage';
import * as migration_20261105_000000_shared_identity from './20261105_000000_shared_identity';
import * as migration_20261115_155653_editorial_workflow from './20261115_155653_editorial_workflow';
import * as migration_20261116_162100_article_hashtags_published_at from './20261116_162100_article_hashtags_published_at';
import * as migration_20261118_120000_username_login from './20261118_120000_username_login';
import * as migration_20261124_120000_quizzes from './20261124_120000_quizzes';
import * as migration_20261124_130000_quiz_titles from './20261124_130000_quiz_titles';
import * as migration_20261126_120000_about_profile_blog_interactions from './20261126_120000_about_profile_blog_interactions';
import * as migration_20261201_120000_drop_reviewer_role from './20261201_120000_drop_reviewer_role';
import * as migration_20261201_130000_article_featured from './20261201_130000_article_featured';

export const migrations = [
  {
    up: migration_20261014_224435.up,
    down: migration_20261014_224435.down,
    name: '20261014_224435',
  },
  {
    up: migration_20261014_224856_storage.up,
    down: migration_20261014_224856_storage.down,
    name: '20261014_224856_storage',
  },
  {
    up: migration_20261105_000000_shared_identity.up,
    down: migration_20261105_000000_shared_identity.down,
    name: '20261105_000000_shared_identity',
  },
  {
    up: migration_20261115_155653_editorial_workflow.up,
    down: migration_20261115_155653_editorial_workflow.down,
    name: '20261115_155653_editorial_workflow',
  },
  {
    up: migration_20261116_162100_article_hashtags_published_at.up,
    down: migration_20261116_162100_article_hashtags_published_at.down,
    name: '20261116_162100_article_hashtags_published_at',
  },
  {
    up: migration_20261118_120000_username_login.up,
    down: migration_20261118_120000_username_login.down,
    name: '20261118_120000_username_login',
  },
  {
    up: migration_20261124_120000_quizzes.up,
    down: migration_20261124_120000_quizzes.down,
    name: '20261124_120000_quizzes',
  },
  {
    up: migration_20261124_130000_quiz_titles.up,
    down: migration_20261124_130000_quiz_titles.down,
    name: '20261124_130000_quiz_titles',
  },
  {
    up: migration_20261126_120000_about_profile_blog_interactions.up,
    down: migration_20261126_120000_about_profile_blog_interactions.down,
    name: '20261126_120000_about_profile_blog_interactions',
  },
  {
    up: migration_20261201_120000_drop_reviewer_role.up,
    down: migration_20261201_120000_drop_reviewer_role.down,
    name: '20261201_120000_drop_reviewer_role',
  },
  {
    up: migration_20261201_130000_article_featured.up,
    down: migration_20261201_130000_article_featured.down,
    name: '20261201_130000_article_featured',
  },
];
