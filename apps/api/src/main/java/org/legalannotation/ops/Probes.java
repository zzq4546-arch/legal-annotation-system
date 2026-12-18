package org.legalannotation.ops;

import java.util.Map;
import org.springframework.boot.availability.ApplicationAvailability;
import org.springframework.boot.availability.LivenessState;
import org.springframework.boot.availability.ReadinessState;
import org.springframework.boot.health.contributor.Status;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
class Probes {
    private final ApplicationAvailability state;
    private final SchemaHealth schema;

    Probes(ApplicationAvailability state, SchemaHealth schema) {
        this.state = state;
        this.schema = schema;
    }

    @GetMapping("/health/live")
    ResponseEntity<?> live() {
        return result(state.getLivenessState() == LivenessState.CORRECT);
    }

    @GetMapping("/health/ready")
    ResponseEntity<?> ready() {
        return result(state.getReadinessState() == ReadinessState.ACCEPTING_TRAFFIC
                && Status.UP.equals(schema.health().getStatus()));
    }

    private ResponseEntity<?> result(boolean up) {
        return ResponseEntity.status(up ? 200 : 503).cacheControl(CacheControl.noStore())
                .body(Map.of("status", up ? "UP" : "DOWN"));
    }
}
