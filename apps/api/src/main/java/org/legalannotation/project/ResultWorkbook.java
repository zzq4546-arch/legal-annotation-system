package org.legalannotation.project;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.*;
import org.legalannotation.project.ResultExports.Export;
import tools.jackson.databind.JsonNode;

// 输入和 JSON 下载共用同一份校验过的快照。原文号、图中号和 UUID 分开保存，矩阵以图中号查图。
final class ResultWorkbook {
    static final int MATRIX_WIDTH = 16383; // XFD 以内，首列保留行名
    private final JsonNode graph;
    private final JsonNode layout;
    private final String text;
    private final XlsxBook book;
    private final Map<String,String> units = new LinkedHashMap<>();
    private final Map<String,String> display = new LinkedHashMap<>();
    private final Map<String,String> original = new HashMap<>();
    private final Map<String,Integer> columns = new HashMap<>();
    private final Map<String,TreeMap<Integer,String>> rows = new HashMap<>();

    private ResultWorkbook(JsonNode graph, JsonNode layout, String text, XlsxBook book) {
        this.graph = graph;
        this.layout = layout;
        this.text = text;
        this.book = book;
        for (var unit : graph.get("units")) units.put(id(unit),unit.get("name").asString());
        numberSpans();
        int r = 0;
        for (var edge : graph.get("relations")) display.put(id(edge),"R"+ ++r);
        for (String key : display.keySet()) columns.put(key,columns.size());
    }

    static byte[] generate(Export data) {
        try (var book = new XlsxBook()) {
            var export = new ResultWorkbook(data.graph(),data.layout(),data.document().text(),book);
            export.notes(data);
            export.body();
            export.elements();
            export.relations();
            export.matrix();
            return book.finish();
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        }
    }

    static byte[] generatePersonal(String title, PersonalController.Snapshot snapshot) {
        try (var book = new XlsxBook()) {
            var export = new ResultWorkbook(snapshot.graph(),snapshot.layout(),snapshot.text(),book);
            book.sheet("说明",new int[]{24,96},"个人标注","内容与核对方法");
            book.cells("文书",title);
            book.cells("版本",snapshot.revision());
            book.cells("文书 ID",snapshot.document_id());
            book.cells("坐标","UTF-16 区间包含起点、不含终点。");
            book.cells("矩阵","箭头从行指向列，无向成员双向列出。");
            export.writeUnits();
            export.body();
            export.elements();
            export.relations();
            export.matrix();
            return book.finish();
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        }
    }

    private static String id(JsonNode value) { return value.get("id").asString(); }

    private void numberSpans() {
        int p = 0, n = 0;
        var order = layout.get("order");
        for (var span : graph.get("spans")) {
            if (span.get("kind").asString().equals("proposition")) {
                original.put(id(span),"P"+ ++p);
                if (order==null) display.put(id(span),"P"+p);
            } else original.put(id(span),"N"+ ++n);
        }
        if (order!=null) order.forEach(key -> display.put(key.asString(),"P"+(display.size()+1)));
    }

    private void notes(Export data) throws IOException {
        var result = data.result();
        var doc = data.document();
        book.sheet("说明",new int[]{24,96},"定稿信息","内容与核对方法");
        book.cells("文书",doc.title());
        book.cells("定稿 ID",result.result_id());
        book.cells("签发时间",result.signed_at());
        book.cells("轮次 ID",result.work_item_id());
        book.cells("文书版本",doc.version_no());
        book.cells("文书版本 ID",doc.document_version_id());
        book.cells("正文 SHA-256",doc.text_sha256());
        book.cells("说理范围","["+doc.reasoning_span().start()+", "+doc.reasoning_span().end()+")");
        book.cells("指南版本",data.guide().version());
        book.cells("指南 ID",data.guide().guide_version_id());
        book.cells("指南规则 SHA-256",data.guide().rules_sha256());
        book.cells("统一切分 ID",data.segment_set_id());
        book.cells("来源提交 1",data.source_submission_ids().getFirst());
        book.cells("来源提交 2",data.source_submission_ids().getLast());
        book.cells("区间","按整份正文的 UTF-16 计数，从 0 开始，包含起点，不包含终点。长文本按片号依次拼接。");
        book.cells("编号","P 为命题，N 为非命题，R 为关系。原文号按出现顺序排列，图中号对应签发时的显示顺序。");
        book.cells("矩阵","按图中号查行列。箭头从行指向列，无向成员双向列出。空白表示无直接连接。非命题不参与。");
        book.cells("嵌套","用参数 ID 回查要素或关系。组合、同一保留成员次序，无推理方向。多元与嵌套以关系明细为准。");
        writeUnits();
    }

    private void writeUnits() throws IOException {
        book.sheet("单元",new int[]{42,56},"单元 ID","单元名称");
        for (var unit : units.entrySet()) book.cells(unit.getKey(),unit.getValue());
    }

    private void body() throws IOException {
        book.sheet("全文",new int[]{10,12,12,98},"片号","起点","终点","冻结正文");
        int piece = 0;
        for (int start=0; start<text.length();) {
            int end = nextEnd(text,start,text.length());
            book.prose(text.substring(start,end),++piece,start,end);
            start = end;
        }
    }

    // 兼顾 Excel 行高和长段换行，全文片段记录绝对偏移，不能在代理对中间断开。
    static int nextEnd(String text, int start, int limit) {
        int end = Math.min(start+420,limit);
        int lines = 0;
        for (int i=start; i<end; i++) {
            if (text.charAt(i)=='\n' && ++lines==10) return i+1;
        }
        if (Character.isHighSurrogate(text.charAt(end-1))) end--;
        return end;
    }

    private void elements() throws IOException {
        book.sheet("要素",new int[]{11,11,14,30,22,11,11,9,42,42,70},
                "原文号","图中号","标签","标签路径","单元","起点","终点","片号","要素 ID","单元 ID","区间全文");
        for (var span : graph.get("spans")) {
            String key = id(span);
            String unit = span.get("unit_id").asString(null);
            String label = span.get("label").asString();
            int start = span.get("start").asInt(), end = span.get("end").asInt();
            int piece = 0;
            for (int offset=start; offset<end;) {
                int next = nextEnd(text,offset,end);
                book.prose(text.substring(offset,next),original.get(key),display.get(key),label,path(label,unit),
                        units.get(unit),start,end,++piece,key,unit);
                offset = next;
            }
        }
    }

    private String path(String code, String unit) {
        if (unit==null) return "非命题 / "+code;
        int split = code.indexOf('-');
        return "命题 / "+(split<0 ? code : code.substring(0,split)+" / "+code);
    }

    private void relations() throws IOException {
        book.sheet("关系明细",new int[]{12,12,20,12,16,14,42,42,42},
                "图中号","类型","单元","参数序号","角色","参数图中号","关系 ID","参数 ID","单元 ID");
        for (var edge : graph.get("relations")) {
            String unit = edge.get("unit_id").asString();
            String type = edge.get("type").asString();
            int i = 0;
            for (var arg : edge.get("args")) {
                String target = arg.asString();
                String role = connect(id(edge),target,type,++i);
                book.cells(display.get(id(edge)),type,units.get(unit),i,role,display.get(target),id(edge),target,unit);
            }
        }
    }

    // 只记录直接引用，不递归展开。反对一条支持时，目标就是该支持节点。
    private String connect(String edge, String arg, String type, int position) {
        if (RelationRules.Link.unordered(type)) {
            String member = type+" 成员 "+position+" 无向";
            mark(edge,arg,member);
            mark(arg,edge,member);
            return "无向成员";
        }
        if (position==1) {
            mark(arg,edge,type+" 来源 →");
            return "来源";
        }
        mark(edge,arg,type+" → 目标");
        return "目标";
    }

    private void mark(String from, String to, String role) {
        rows.computeIfAbsent(from,k -> new TreeMap<>()).put(columns.get(to),role);
    }

    private void matrix() throws IOException {
        var labels = new ArrayList<>(display.values());
        int count = Math.max(1,Math.ceilDiv(labels.size(),MATRIX_WIDTH));
        for (int i=0; i<count; i++) {
            int first = i*MATRIX_WIDTH, last = Math.min(first+MATRIX_WIDTH,labels.size());
            var header = new ArrayList<>(labels.subList(first,last));
            header.addFirst("行 → 列");
            String name = count==1 ? "矩阵" : "矩阵"+(i+1);
            book.sheet(name,new int[]{16,22},header.toArray(String[]::new));
            for (var node : display.entrySet()) {
                var values = new TreeMap<Integer,String>();
                var row = rows.get(node.getKey());
                if (row!=null) row.subMap(first,last).forEach((col,role) -> values.put(col-first+1,role));
                book.sparse(node.getValue(),values);
            }
        }
    }
}
