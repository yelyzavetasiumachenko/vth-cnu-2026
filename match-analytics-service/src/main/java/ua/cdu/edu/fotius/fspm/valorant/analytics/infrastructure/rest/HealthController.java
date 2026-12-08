package ua.cdu.edu.fotius.fspm.valorant.analytics.infrastructure.rest;

import io.micronaut.http.HttpResponse;
import io.micronaut.http.HttpStatus;
import io.micronaut.http.annotation.Controller;
import io.micronaut.http.annotation.Get;
import io.micronaut.scheduling.TaskExecutors;
import io.micronaut.scheduling.annotation.ExecuteOn;
import io.micronaut.serde.annotation.Serdeable;
import jakarta.inject.Inject;
import org.jdbi.v3.core.Jdbi;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.time.Instant;

@Controller("/api/v1/health")
public class HealthController {

    private static final Logger log = LoggerFactory.getLogger(HealthController.class);
    private static final String SERVICE_NAME = "match-analytics-service";

    private final Jdbi jdbi;

    @Inject
    public HealthController(Jdbi jdbi) {
        this.jdbi = jdbi;
    }

    @Serdeable
    public record HealthResponse(String status, String service, String database, String timestamp) {}

    @ExecuteOn(TaskExecutors.BLOCKING)
    @Get
    public HttpResponse<HealthResponse> checkHealth() {
        String now = Instant.now().toString();
        try {
            Integer dbCheck = jdbi.withHandle(handle ->
                handle.createQuery("SELECT 1").mapTo(Integer.class).one()
            );
            if (dbCheck != null && dbCheck == 1) {
                return HttpResponse.ok(new HealthResponse("UP", SERVICE_NAME, "UP", now));
            }
            log.warn("GET /api/v1/health - unexpected DB ping result: {}", dbCheck);
            return HttpResponse.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(new HealthResponse("DOWN", SERVICE_NAME, "DOWN", now));
        } catch (Exception e) {
            log.error("GET /api/v1/health - PostgreSQL connectivity check failed: {}", e.getMessage());
            return HttpResponse.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(new HealthResponse("DOWN", SERVICE_NAME, "DOWN", now));
        }
    }
}