package org.legalannotation;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.simple.JdbcClient;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(properties={"annotation.imports.enabled=false","annotation.archives.enabled=false"})
class MigrationTest {
    @Test
    void limitsDraftAccessToTheCurrentTransaction(@Autowired JdbcClient db) {
        assertThat(db.sql("SELECT row_security_active('drafts')").query(Boolean.class).single()).isTrue();
        assertThat(db.sql("SELECT has_table_privilege('drafts','DELETE')").query(Boolean.class).single()).isFalse();
        assertThat(db.sql("SELECT has_column_privilege('drafts','progress_id','UPDATE')")
                .query(Boolean.class).single()).isFalse();
        assertThat(db.sql("SELECT has_column_privilege('drafts','payload','UPDATE')")
                .query(Boolean.class).single()).isTrue();
        assertThat(db.sql("SELECT count(*) FROM drafts").query(Long.class).single()).isZero();
    }

    @Test
    void keepsFormalInputsAppendOnly(@Autowired JdbcClient db) {
        for (var table : new String[]{"submissions","review_inputs","segment_sets","segmentation_metrics",
                "review_decisions","expert_events","final_results","finalize_requests","file_downloads","import_plans","historical_samples"}) {
            assertThat(db.sql("SELECT has_table_privilege(?, 'INSERT')").param(table).query(Boolean.class).single()).isTrue();
            assertThat(db.sql("SELECT has_table_privilege(?, 'UPDATE,DELETE')").param(table).query(Boolean.class).single()).isFalse();
        }
    }

    @Test
    void isolatesPracticeAttempts(@Autowired JdbcClient db) {
        assertThat(db.sql("SELECT row_security_active('practice_attempts')").query(Boolean.class).single()).isTrue();
        assertThat(db.sql("SELECT has_column_privilege('practice_attempts','student_id','UPDATE')")
                .query(Boolean.class).single()).isFalse();
        assertThat(db.sql("SELECT count(*) FROM practice_attempts").query(Long.class).single()).isZero();
    }

    @Test
    void hidesPracticeFeedbackWithoutIdentity(@Autowired JdbcClient db) {
        assertThat(db.sql("SELECT count(*) FROM practice_reviews").query(Long.class).single()).isZero();
        assertThat(db.sql("SELECT row_security_active('practice_messages')").query(Boolean.class).single()).isTrue();
        assertThat(db.sql("SELECT has_table_privilege('practice_messages','UPDATE,DELETE')")
                .query(Boolean.class).single()).isFalse();
    }

    @Test
    void protectsTeachingAnswers(@Autowired JdbcClient db) {
        assertThat(db.sql("SELECT has_table_privilege('example_answers','SELECT,UPDATE,DELETE')")
                .query(Boolean.class).single()).isFalse();
        assertThat(db.sql("SELECT has_table_privilege('examples','UPDATE,DELETE')")
                .query(Boolean.class).single()).isFalse();
    }

    @Test
    void migratesCoreTablesOnlyOnce(@Autowired Flyway flyway, @Autowired JdbcClient jdbc) {
        flyway.validate();
        assertThat(jdbc.sql("SELECT version FROM runtime_schema WHERE success").query(String.class).single())
                .isEqualTo("27");
        assertThat(flyway.info().applied()).extracting(m -> m.getVersion().toString())
                .contains("1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "17", "18", "19", "20", "21", "22", "23", "24", "25", "26", "27");
        assertThat(flyway.migrate().migrationsExecuted).isZero();
        assertThat(jdbc.sql("""
                select count(*) from pg_tables
                where schemaname = 'public' and tablename <> 'flyway_schema_history'
                """).query(Integer.class).single()).isEqualTo(52);
        assertThat(jdbc.sql("""
                select count(*) from pg_constraint
                where conrelid = 'projects'::regclass and conname = 'projects_active_status_consistent'
                  and contype = 'c' and convalidated
                """).query(Integer.class).single()).isEqualTo(1);
        assertThat(jdbc.sql("""
                select count(*) from pg_trigger
                where tgrelid = 'projects'::regclass and tgname = 'projects_fill_missing_code' and tgenabled = 'O'
                """).query(Integer.class).single()).isEqualTo(1);
        assertThat(jdbc.sql("select has_table_privilege('account_codes','SELECT,INSERT,UPDATE,DELETE')")
                .query(Boolean.class).single()).isFalse();
        var owner = JdbcClient.create(flyway.getConfiguration().getDataSource());
        assertThat(jdbc.sql("select current_user").query(String.class).single())
                .isNotEqualTo(owner.sql("select current_user").query(String.class).single());
        assertThat(jdbc.sql("select has_table_privilege('users', 'UPDATE')").query(Boolean.class).single())
                .isFalse();
    }
}
