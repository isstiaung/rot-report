-- An earlier build of 0.2.0 kept the first line of a post you stopped on, for the "Was it worth it?" question.
-- Nothing of a post's words is kept any more: the question names the post by its account, category and time.
DROP TABLE IF EXISTS worth_hint;
-- The nightly job that cleared those lines is gone too; its past runs are taken off the Health page.
DELETE FROM job_run WHERE job = 'hints';
