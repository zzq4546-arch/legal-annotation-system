package org.legalannotation.project;

import java.util.UUID;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.MultipartException;
import org.springframework.web.bind.ServletRequestBindingException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.HttpMediaTypeNotSupportedException;

class ProjectError extends RuntimeException {
    final int status;
    final String code;

    ProjectError(int status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }

    static ProjectError missing() {
        return new ProjectError(404, "NOT_FOUND", "无法打开此内容。");
    }

    static ProjectError forbidden() {
        return new ProjectError(403, "FORBIDDEN", "当前账号没有此权限。");
    }

    static ProjectError invalid(String message) {
        return new ProjectError(422, "INVALID_BUSINESS_DATA", message);
    }

    static ProjectError conflict(String message) {
        return new ProjectError(409, "STAGE_CONFLICT", message);
    }

    static ProjectError malformed() {
        return new ProjectError(400, "INVALID_REQUEST", "请检查请求字段和格式。");
    }
}

@RestControllerAdvice
class ProjectErrors {
    record Problem(String code, String message, UUID request_id) {}

    @ExceptionHandler(ProjectError.class)
    ResponseEntity<Problem> error(ProjectError error) {
        return ResponseEntity.status(error.status)
                .body(new Problem(error.code, error.getMessage(), org.legalannotation.ops.RequestLog.id()));
    }

    @ExceptionHandler({ServletRequestBindingException.class, MethodArgumentNotValidException.class,
            MethodArgumentTypeMismatchException.class, HttpMessageNotReadableException.class,
            MultipartException.class})
    ResponseEntity<Problem> badRequest() {
        return error(ProjectError.malformed());
    }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    ResponseEntity<Problem> tooLarge() {
        return error(new ProjectError(413, "UPLOAD_TOO_LARGE", "文件超出限制。PDF 和 DOCX 上限 10 MiB，TXT 和正文上限 2 MiB。"));
    }

    @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
    ResponseEntity<Problem> unsupported() {
        return error(new ProjectError(415, "UNSUPPORTED_INPUT", "不支持此数据格式。"));
    }
}
